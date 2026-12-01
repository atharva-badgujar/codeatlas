import fs from 'node:fs';
import path from 'node:path';
import type { Graph } from '@codeatlas/core';
import { buildContext, buildInsights } from './insights';

const MAX_FILE_BYTES = 2 * 1024 * 1024; // same cap as the live viewer's /api/source
const MAX_SOURCE_TOTAL = 40 * 1024 * 1024;

export interface Snapshot {
  shared: { exportedAt: string; source: boolean; note: string };
  api: Record<string, unknown>;
  /** File text by project-relative path; absent when the source was left out. */
  sources?: Record<string, string>;
}

export interface SnapshotResult {
  snapshot: Snapshot;
  /** Files whose text went in, and files left out for size. */
  sourceFiles: number;
  skipped: string[];
}

const readJson = (dir: string, name: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch {
    return null;
  }
};

/**
 * Everything the viewer needs, read from a results folder, with the machine's folder names replaced by the project
 * name so a shared file does not reveal where the project lives. `triage` is left empty: dismissals are personal.
 */
export function buildSnapshot(resultsDir: string, options: { includeSource: boolean; now?: Date }): SnapshotResult {
  const graph = readJson(resultsDir, 'graph.json') as Graph | null;
  const findings = readJson(resultsDir, 'findings.json');
  const meta = readJson(resultsDir, 'meta.json') as { root: string; project?: string } | null;
  if (!graph || !findings || !meta) throw new Error(`No scan found in ${resultsDir}.`);

  const root = meta.root;
  const name = path.basename(meta.project ?? root) || 'project';
  const sources: Record<string, string> = {};
  const skipped: string[] = [];
  let total = 0;
  if (options.includeSource) {
    for (const n of graph.nodes) {
      if (n.kind !== 'file') continue;
      try {
        const abs = path.join(root, n.name);
        const size = fs.statSync(abs).size;
        if (size > MAX_FILE_BYTES || total + size > MAX_SOURCE_TOTAL) { skipped.push(n.name); continue; }
        sources[n.name] = fs.readFileSync(abs, 'utf8');
        total += size;
      } catch {
        skipped.push(n.name);
      }
    }
  }

  const review = readJson(resultsDir, 'review.json');
  let reviewMarkdown = '';
  try { reviewMarkdown = fs.readFileSync(path.join(resultsDir, 'review.md'), 'utf8'); } catch { /* no review */ }
  const snapshot: Snapshot = {
    shared: {
      exportedAt: (options.now ?? new Date()).toISOString(),
      source: options.includeSource,
      note: options.includeSource ? 'Structure and source code are included.' : 'Structure only. The source code was left out.',
    },
    api: {
      graph, findings, meta: { ...meta, root: name, project: name },
      architecture: readJson(resultsDir, 'architecture.json'), triage: {}, env: null, review, reviewMarkdown,
      // The agent log stays private to whoever ran the agent.
      insights: { ...buildInsights(buildContext(graph, root, resultsDir), resultsDir), agentLog: [] },
    },
    ...(options.includeSource ? { sources } : {}),
  };
  // Absolute paths can hide in warnings, evidence and review text: swap every one for the project name.
  const clean = JSON.stringify(snapshot).split(root).join(name);
  return { snapshot: JSON.parse(clean) as Snapshot, sourceFiles: Object.keys(sources).length, skipped };
}

const MIME_FONT = 'font/woff2';

/**
 * One HTML file holding the viewer and the snapshot: scripts, styles and fonts inlined, nothing fetched, so it opens from
 * a download, an email attachment or any static host. Throws if the built viewer is not shaped as expected.
 */
export function inlineViewer(uiDir: string, snapshot: Snapshot): string {
  const original = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');
  const asset = (ref: string): Buffer => fs.readFileSync(path.join(uiDir, ref.replace(/^\.\//, '')));
  const jsRef = /<script type="module"[^>]*src="([^"]+)"/.exec(original)?.[1];
  const cssRef = /<link rel="stylesheet"[^>]*href="([^"]+)"/.exec(original)?.[1];
  if (!jsRef || !cssRef) throw new Error('The built viewer has an unexpected shape. Rebuild it with: npm run build -w @codeatlas/ui');
  // `$` in replacement text is special to String.replace, so every substitution below goes through a function.
  let html = original.replace(/<script type="module"[^>]*><\/script>\s*/, () => '');

  let css = asset(cssRef).toString('utf8');
  // Keep one font format (woff2 reaches every current browser); the older fallback only adds size.
  css = css.replace(/,\s*url\([^)]*\.woff\)\s*format\(["']woff["']\)/g, '');
  css = css.replace(/url\(([^)]+)\)/g, (whole, raw: string) => {
    const ref = raw.replace(/["']/g, '');
    if (!ref.endsWith('.woff2')) return whole;
    return `url(data:${MIME_FONT};base64,${fs.readFileSync(path.join(uiDir, 'assets', path.basename(ref))).toString('base64')})`;
  });
  const js = asset(jsRef).toString('utf8').replace(/<\/script/gi, '<\\/script');
  // JSON inside a script element: `<` must not appear raw, or "</script>" in the data would end the element.
  const data = JSON.stringify(snapshot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

  html = html.replace(/<link rel="stylesheet"[^>]*>\s*/, () => `<style>${css}</style>\n`);
  html = html.replace('<title>codeatlas</title>', () => `<title>${escapeHtml(String((snapshot.api.meta as { project: string }).project))} · codeatlas</title>`);
  return html.replace('</body>', () => `<script type="application/json" id="codeatlas-snapshot">${data}</script>\n<script type="module">${js}</script>\n</body>`);
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
