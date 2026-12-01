import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reviewRepo, stableId } from '../src/index';

// Everything below happens in a throwaway repo under the OS temp dir. No real repository is touched.
const PREFIX = 'codeatlas-review-test-';
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let repo = '';
let out = '';

const git = (...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } },
  );
const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), 'utf8');

beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  repo = path.join(root, 'repo');
  out = path.join(root, 'out');
  fs.cpSync(fixture, repo, { recursive: true });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  // ---- head: planted changes ----
  // 1. modify getInvoice (reachable from a route and a client call)
  write('server/handlers.js', read('server/handlers.js').replace('return invoices.find((i) => i.id === id);', 'const found = invoices.find((i) => i.id === id);\n  return found || null;'));
  // 2. remove buildInvoice while createInvoice still calls it
  write('server/handlers.js', read('server/handlers.js').replace(/function buildInvoice\(body\) \{[\s\S]*?\n\}\n\n/, ''));
  // 3. add a function + a new route nobody calls
  write('server/handlers.js', read('server/handlers.js').replace('// Planted: nothing calls', 'function removeInvoice(req, res) {\n  res.status(204).end();\n}\n\n// Planted: nothing calls').replace('module.exports = { listInvoices, getInvoice, createInvoice, requireAuth }', 'module.exports = { listInvoices, getInvoice, createInvoice, requireAuth, removeInvoice }'));
  write('server/app.js', read('server/app.js')
    .replace('createInvoice, requireAuth }', 'createInvoice, requireAuth, removeInvoice }')
    .replace("app.get('/api/invoices', listInvoices);\n", "app.delete('/api/invoices/:id', removeInvoice);\n"));
  // 4. resolve the duplicate by deleting formatAmount
  write('server/format.js', read('server/format.js').replace(/\/\/ Planted: same logic[\s\S]*?\n\}\n\n/, '').replace('module.exports = { formatTotal, formatAmount };', 'module.exports = { formatTotal };'));
  // 5. introduce a new import cycle
  write('py/cyc_a.py', 'from .cyc_b import b_value\n\n\ndef a_value():\n    return b_value()\n');
  write('py/cyc_b.py', 'from .cyc_a import a_value\n\n\ndef b_value():\n    return a_value()\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
});

afterAll(() => {
  // Remove only the temp directory this test created.
  const root = path.dirname(repo);
  if (root.startsWith(os.tmpdir()) && path.basename(root).startsWith(PREFIX)) fs.rmSync(root, { recursive: true, force: true });
});

describe('reviewRepo: structural review of a git change', () => {
  let result: ReturnType<typeof reviewRepo>;
  beforeAll(() => {
    result = reviewRepo({ dir: repo, base: 'HEAD~1', head: 'HEAD', outDir: out });
  });

  it('classifies functions as added, modified and removed', () => {
    const f = result.review.functions;
    expect(f.added.map((x) => x.name)).toEqual(expect.arrayContaining(['removeInvoice', 'a_value', 'b_value']));
    expect(f.modified.map((x) => x.name)).toContain('getInvoice');
    expect(f.removed.map((x) => x.name)).toEqual(expect.arrayContaining(['buildInvoice', 'formatAmount']));
  });

  it('reports added and removed routes', () => {
    expect(result.review.routes.added.map((r) => r.name)).toEqual(['DELETE /api/invoices/:id']);
    expect(result.review.routes.removed.map((r) => r.name)).toEqual(['GET /api/invoices']);
  });

  it('separates new findings from resolved ones', () => {
    const titles = result.review.newFindings.map((f) => f.title);
    expect(titles.some((t) => t.startsWith('Circular import: py/cyc_a.py'))).toBe(true);
    expect(titles).toContain('No server route found for GET /api/invoices');
    expect(result.review.resolvedFindings.map((f) => f.title)).toContain('Duplicate code: formatAmount, formatTotal');
    // The planted problems that were already there are not "new".
    expect(titles.some((t) => t.includes('py/jobs.py'))).toBe(false);
  });

  it('computes blast radius through route and client call', () => {
    const imp = result.review.impact.find((i) => i.name === 'getInvoice')!;
    expect(imp.status).toBe('modified');
    expect(imp.routes).toEqual(['GET /api/invoices/:id']);
    expect(imp.clientCalls).toHaveLength(1);
    expect(imp.callers).toBeGreaterThanOrEqual(3);
  });

  it('anchors comments to the right file and line, with a code snippet', () => {
    const removed = result.review.comments.find((c) => c.title === 'Call to removed function: buildInvoice')!;
    expect(removed.severity).toBe('high');
    expect(removed.file).toBe('server/handlers.js');
    const lineText = read('server/handlers.js').split('\n')[removed.line - 1];
    expect(lineText).toContain('buildInvoice(req.body)');
    expect(removed.snippet.join('\n')).toContain('buildInvoice(req.body)');

    expect(result.review.comments.some((c) => c.title === 'New route: DELETE /api/invoices/:id' && c.severity === 'info')).toBe(true);
    expect(result.review.comments.some((c) => c.title === 'High-impact change: getInvoice')).toBe(true);
  });

  it('renders PR-ready Markdown with a Mermaid diagram', () => {
    const md = result.markdown;
    for (const heading of ['# codeatlas review', '## Walkthrough', '## New findings', '## Resolved by this change', '## Impact of changed code', '## Inline comments']) {
      expect(md).toContain(heading);
    }
    expect(md).toContain('```mermaid\nflowchart LR');
    expect(md).toContain('Call to removed function: buildInvoice');
  });

  it('carries an architecture marked with what the change did', () => {
    const arch = result.review.architecture!;
    expect(arch).toBeDefined();
    const marked = arch.containers.flatMap((c) => [c.change, ...c.components.map((k) => k.change)]).filter(Boolean);
    expect(marked.length).toBeGreaterThan(0);
  });

  it('is deterministic across runs', () => {
    const again = reviewRepo({ dir: repo, base: 'HEAD~1', head: 'HEAD', outDir: out });
    expect(JSON.stringify(again.review)).toBe(JSON.stringify(result.review));
    expect(again.markdown).toBe(result.markdown);
  });

  it('never modifies the repository it reviews', () => {
    expect(git('status', '--porcelain').trim()).toBe('');
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('2');
  });
});

describe('reviewRepo: working tree and guards', () => {
  it('reviews uncommitted changes, including new untracked files', () => {
    write('server/extra.js', 'function brandNew(x) {\n  return x + 1;\n}\nmodule.exports = { brandNew };\n');
    try {
      const r = reviewRepo({ dir: repo, base: 'HEAD', head: 'WORKTREE', outDir: out });
      expect(r.review.functions.added.map((f) => f.name)).toContain('brandNew');
      expect(r.review.files.find((f) => f.file === 'server/extra.js')?.status).toBe('added');
      expect(r.review.headSha).toBeNull();
    } finally {
      fs.rmSync(path.join(repo, 'server/extra.js'));
    }
  });

  it('rejects unknown refs and output inside the reviewed repo', () => {
    expect(() => reviewRepo({ dir: repo, base: 'no-such-ref', outDir: out })).toThrow(/unknown git ref/);
    expect(() => reviewRepo({ dir: repo, base: 'HEAD~1', outDir: path.join(repo, 'review-out') })).toThrow(/refusing to write/);
  });

  it('treats the same code at a different line as the same thing', () => {
    expect(stableId('fn:a.js#foo@12')).toBe(stableId('fn:a.js#foo@40'));
    expect(stableId('route:a.js:3:GET /x')).toBe(stableId('route:a.js:90:GET /x'));
    expect(stableId('fn:a.js#foo@12')).not.toBe(stableId('fn:a.js#bar@12'));
  });
});
