import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Graph } from '@codeatlas/core';
import { TRIAGE_REASONS, readTriage, setTriage, type TriageReason } from './results';
import { buildContext, buildInsights, flowchartFor } from './insights';
import type { Ctx } from '@codeatlas/context';
import { bold, cyan, dim, fail, note } from './term';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/**
 * The folder that holds `bin/` and `packages/ui/dist`: the repository when running from source, the installed package
 * when running the bundled `dist/codeatlas.mjs`. Found by walking up, so it is right in both.
 */
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      if ((JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string }).name === 'codeatlas') return dir;
    } catch {
      /* no package.json here: keep walking up */
    }
    const up = path.dirname(dir);
    if (up === dir) throw new Error('could not find the folder codeatlas is installed in');
    dir = up;
  }
}

export const REPO_ROOT = findRoot();
export const UI_DIR = path.join(REPO_ROOT, 'packages/ui/dist');

/** Builds the viewer on first use so `codeatlas` works straight after `npm install`. */
export function ensureUi(): boolean {
  if (fs.existsSync(path.join(UI_DIR, 'index.html'))) return true;
  console.log(dim('Building the viewer (first run only)…'));
  const res = spawnSync('npm', ['run', 'build', '-w', '@codeatlas/ui', '--silent'], { cwd: REPO_ROOT, stdio: 'inherit' });
  return res.status === 0 && fs.existsSync(path.join(UI_DIR, 'index.html'));
}

function openBrowser(url: string): void {
  const win = process.platform === 'win32';
  const cmd = process.platform === 'darwin' ? 'open' : win ? 'cmd' : 'xdg-open';
  try {
    spawn(cmd, win ? ['/c', 'start', '', url] : [url], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
  } catch {
    /* no browser available: the URL is printed anyway */
  }
}

export interface ServeOptions {
  port: number;
  open: boolean;
  /** Whether `codeatlas` is on PATH (shapes the MCP setup snippets shown in the viewer). */
  onPath?: boolean;
}

/**
 * Local-only viewer: binds 127.0.0.1, serves the built UI plus read-only JSON endpoints.
 * `/api/source` only serves files that are nodes of the scanned graph (no path traversal).
 */
export function serve(outDir: string, options: ServeOptions): void {
  const read = (name: string): string => fs.readFileSync(path.join(outDir, name), 'utf8');
  let graph: Graph;
  let meta: { root: string };
  try {
    graph = JSON.parse(read('graph.json')) as Graph;
    meta = JSON.parse(read('meta.json')) as { root: string };
    read('findings.json');
  } catch {
    return fail(`No scan found in ${outDir}. Run "codeatlas" in a project folder first.`);
  }
  if (!ensureUi()) return fail('The viewer could not be built. Run: npm run build -w @codeatlas/ui');

  const files = new Set(graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name));
  const json = (res: http.ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  // Built on first use: history and clustering take a moment, and most visits never need them.
  let ctx: Ctx | undefined;
  const context = (): Ctx => (ctx ??= buildContext(graph, meta.root, outDir));
  let port = options.port;
  const findingIds = (): Set<string> => {
    try {
      return new Set((JSON.parse(read('findings.json')) as Array<{ id: string }>).map((f) => f.id));
    } catch {
      return new Set();
    }
  };

  /** The only write: dismissing or reopening an issue, stored in the results folder (never the project). */
  const triage = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    // Only the viewer's own page may write: blocks other websites from posting to this local port.
    const origin = req.headers.origin;
    const host = req.headers.host;
    if ((origin && origin !== `http://127.0.0.1:${port}`) || host !== `127.0.0.1:${port}` || !String(req.headers['content-type']).startsWith('application/json')) {
      return json(res, 403, { error: 'forbidden' });
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10_000) req.destroy();
    });
    req.on('end', () => {
      try {
        const { id, state, reason, note: text } = JSON.parse(body) as { id: string; state: 'open' | 'dismissed'; reason?: TriageReason; note?: string };
        if (!findingIds().has(id)) return json(res, 404, { error: 'unknown finding' });
        if (state === 'dismissed' && !TRIAGE_REASONS.includes(reason as TriageReason)) return json(res, 400, { error: 'reason required' });
        const all = setTriage(outDir, id, state === 'dismissed' ? { state, reason: reason as TriageReason, note: text?.slice(0, 500), at: new Date().toISOString() } : null);
        return json(res, 200, all);
      } catch {
        return json(res, 400, { error: 'bad request' });
      }
    });
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/api/triage') return triage(req, res);
    if (req.method !== 'GET') return json(res, 405, { error: 'read-only' });
    if (url.pathname === '/api/triage') return json(res, 200, readTriage(outDir));
    if (url.pathname === '/api/insights') {
      try {
        return json(res, 200, buildInsights(context(), outDir));
      } catch (err) {
        return json(res, 500, { error: (err as Error).message });
      }
    }
    if (url.pathname === '/api/flowchart') return json(res, 200, flowchartFor(context(), url.searchParams.get('id') ?? '') ?? 'null');
    if (url.pathname === '/api/env') return json(res, 200, { launcher: path.join(REPO_ROOT, 'bin', 'codeatlas.mjs'), node: process.execPath, onPath: options.onPath ?? false });

    if (url.pathname === '/api/graph') return json(res, 200, read('graph.json'));
    if (url.pathname === '/api/findings') return json(res, 200, read('findings.json'));
    if (url.pathname === '/api/meta') return json(res, 200, read('meta.json'));
    if (url.pathname === '/api/architecture') {
      // Results written by an older version have none; the viewer then works it out itself.
      try {
        return json(res, 200, read('architecture.json'));
      } catch {
        return json(res, 200, 'null');
      }
    }
    if (url.pathname === '/api/review' || url.pathname === '/api/review.md') {
      const isMd = url.pathname.endsWith('.md');
      try {
        const body = read(isMd ? 'review.md' : 'review.json');
        if (!isMd) return json(res, 200, body);
        res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(body);
      } catch {
        // Not an error: this output folder simply has no review. `null` keeps the browser console clean.
        if (!isMd) return json(res, 200, 'null');
        return json(res, 404, { error: 'no review in this output directory' });
      }
    }
    if (url.pathname === '/api/source') {
      const file = url.searchParams.get('file') ?? '';
      if (!files.has(file)) return json(res, 404, { error: 'unknown file' });
      const abs = path.join(meta.root, file);
      try {
        if (fs.statSync(abs).size > MAX_SOURCE_BYTES) return json(res, 413, { error: 'file too large' });
        return json(res, 200, { file, text: fs.readFileSync(abs, 'utf8') });
      } catch {
        return json(res, 404, { error: 'file not readable' });
      }
    }

    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const abs = path.resolve(UI_DIR, rel);
    if (!abs.startsWith(UI_DIR + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(abs)] ?? 'application/octet-stream' });
    fs.createReadStream(abs).pipe(res);
  });

  // If the port is taken, try the next ones instead of failing.
  const listen = (tryPort: number, attemptsLeft: number): void => {
    port = tryPort;
    // Handlers are per attempt and removed once the attempt resolves, so a failed port never announces itself later.
    const onError = (err: NodeJS.ErrnoException): void => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) listen(tryPort + 1, attemptsLeft - 1);
      else fail(`Could not start the viewer: ${err.message}`);
    };
    const onListening = (): void => {
      server.off('error', onError);
      const url = `http://127.0.0.1:${port}`;
      console.log(`\n${bold('Viewer')}  ${cyan(url)}   ${dim('(Ctrl+C to stop)')}`);
      note('Local only: bound to 127.0.0.1, read-only, nothing is uploaded.');
      if (options.open) openBrowser(url);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(tryPort, '127.0.0.1');
  };
  listen(options.port, 20);
}
