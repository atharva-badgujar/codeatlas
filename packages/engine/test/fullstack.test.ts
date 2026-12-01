import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findingSeverity } from '@codeatlas/core';
import { scanRepo } from '../src/index';

const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const expected = JSON.parse(fs.readFileSync(`${fixture}/EXPECTED.json`, 'utf8'));
const result = scanRepo(fixture);
const { graph, findings } = result;

const confident = (kind: string) =>
  findings.filter((f) => f.kind === kind && (f.certainty === 'certain' || f.certainty === 'likely'));
const nameOf = (id: string): string => graph.nodes.find((n) => n.id === id)?.name ?? id;
const fnKey = (id: string): string => {
  const n = graph.nodes.find((x) => x.id === id)!;
  return `${n.loc!.file}#${n.name}`;
};

describe('scanRepo on fixtures/fullstack', () => {
  it('reports only the skipped generated file as a notice', () => {
    expect(result.warnings).toEqual([
      expect.stringMatching(/^Skipped 1 generated or minified file \(for example server\/bundle-4f2a\.js\)/),
    ]);
  });

  it('leaves out generated code: build folders, committed bundles and git-ignored files', () => {
    const files = graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name);
    expect(files.some((f) => f.startsWith('ui-dist/'))).toBe(false); // build folder (named like ui-dist)
    expect(files).not.toContain('server/bundle-4f2a.js'); // minified bundle, found by its shape
    expect(files.some((f) => f.startsWith('gitignored/'))).toBe(false); // listed in .gitignore
    expect(result.stats.usedGitFileList).toBe(true);
    // Nothing in the findings may point at generated code (this was the bug: 45 identical minified functions "duplicated").
    const where = findings.flatMap((f) => f.evidence.map((l) => l.file));
    expect(where.some((f) => /ui-dist|bundle-4f2a|gitignored/.test(f))).toBe(false);
  });

  it('without git, still skips build folders and minified bundles (it cannot know .gitignore)', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-nogit-test-'));
    try {
      fs.cpSync(fixture, copy, { recursive: true });
      const plain = scanRepo(copy);
      const names = plain.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name);
      expect(plain.stats.usedGitFileList).toBe(false);
      expect(names.some((f) => f.startsWith('ui-dist/'))).toBe(false);
      expect(names).not.toContain('server/bundle-4f2a.js');
      expect(names).toContain('gitignored/old_copy.js'); // documented limit: no git, no .gitignore
    } finally {
      if (path.basename(copy).startsWith('codeatlas-nogit-test-') && copy.startsWith(os.tmpdir())) fs.rmSync(copy, { recursive: true, force: true });
    }
  });

  it('finds exactly the planted import cycles', () => {
    const got = confident('import-cycle')
      .filter((f) => !f.title.startsWith('Circular import that works today'))
      .map((f) => f.nodeIds.map((id) => id.replace(/^file:/, '')).sort())
      .sort();
    expect(got).toEqual(expected.importCycles);
    // Both files use the other's value while loading, so this one is Major.
    const real = findings.find((f) => f.nodeIds.includes('file:client/src/loadtime/x.ts'))!;
    expect(real.title).toMatch(/^Circular import: /);
    expect(findingSeverity(real)).toBe('major');
  });

  it('separates a loop that works today (names only used inside functions) from one that breaks on load', () => {
    const got = findings.filter((f) => f.title.startsWith('Circular import that works today')).map((f) => f.nodeIds.map((id) => id.replace(/^file:/, '')).sort());
    expect(got).toEqual(expected.deferredCycles);
    expect(findingSeverity(findings.find((f) => f.title.startsWith('Circular import that works today'))!)).toBe('minor');
    const edge = graph.edges.find((e) => e.kind === 'imports' && e.from === 'file:client/src/deferred/panel.ts');
    expect(edge?.label).toBe('deferred');
  });

  it('reports a loop that exists only through a function-level import as "possible", not as a cycle', () => {
    const lazy = findings.filter((f) => f.kind === 'import-cycle' && f.title.startsWith('Import loop broken by a lazy import'));
    expect(lazy).toHaveLength(1);
    expect(lazy[0].certainty).toBe('possible');
    expect(lazy[0].nodeIds.sort()).toEqual(['file:py/lazy_a.py', 'file:py/lazy_b.py']);
    const edge = graph.edges.find((e) => e.kind === 'imports' && e.from === 'file:py/lazy_b.py' && e.to === 'file:py/lazy_a.py');
    expect(edge?.label).toBe('lazy');
  });

  it('finds exactly the planted unused functions', () => {
    const got = confident('unused-function').map((f) => fnKey(f.nodeIds[0])).sort();
    expect(got).toEqual(expected.unusedFunctions);
  });

  it('tags dead code in retired-looking folders as legacy, and rates it a nitpick', () => {
    const legacy = confident('unused-function').filter((f) => f.tags?.includes('legacy')).map((f) => fnKey(f.nodeIds[0]));
    expect(legacy).toEqual(expected.legacyUnused);
    for (const f of findings.filter((x) => x.tags?.includes('legacy'))) expect(findingSeverity(f)).toBe('nitpick');
  });

  it('finds exactly the planted duplicates', () => {
    const got = confident('duplicate-code').map((f) => f.nodeIds.map(fnKey).sort()).sort();
    expect(got).toEqual(expected.duplicates);
  });

  it('marks a copy in a retired folder as legacy and a copy across apps as cross-app', () => {
    const withTag = (tag: string) => confident('duplicate-code').filter((f) => f.tags?.includes(tag)).map((f) => f.nodeIds.map(fnKey).sort());
    expect(withTag('legacy')).toEqual(expected.legacyDuplicates);
    expect(withTag('cross-app')).toEqual(expected.crossAppDuplicates);
  });

  it('flags the client call that has no server route', () => {
    const got = findings.filter((f) => f.kind === 'unmatched-endpoint').map((f) => nameOf(f.nodeIds[0]));
    expect(got).toEqual(expected.unmatchedEndpoints);
  });

  it('does not report calls to other companies\' APIs as broken links', () => {
    const external = graph.nodes.filter((n) => n.kind === 'endpoint' && n.meta?.external).map((n) => n.name).sort();
    expect(external).toEqual(expected.externalEndpoints);
    const reported = findings.filter((f) => f.kind === 'unmatched-endpoint').map((f) => nameOf(f.nodeIds[0]));
    for (const name of expected.externalEndpoints) expect(reported).not.toContain(name);
  });

  it('applies the router mount prefix, so a route served at / under /api/mailboxes is found', () => {
    const route = graph.nodes.find((n) => n.kind === 'route' && n.loc?.file === 'server/routes/mail.js' && n.meta?.localPath === '/');
    expect(route?.name).toBe('GET /api/mailboxes');
  });

  it('links client calls to server routes across languages', () => {
    const links = graph.edges
      .filter((e) => e.kind === 'http-calls' && e.to.startsWith('route:'))
      .map((e) => [nameOf(e.from), nameOf(e.to)])
      .sort();
    expect(links).toEqual([...expected.httpLinks].sort());
  });

  it('connects route -> handler -> callee (Express inline handler and FastAPI)', () => {
    const edge = (kind: string, from: string, to: string) =>
      graph.edges.some((e) => e.kind === kind && nameOf(e.from) === from && nameOf(e.to) === to);
    expect(edge('handles', 'GET /api/invoices/:id', 'GET /api/invoices/:id handler')).toBe(true);
    expect(edge('calls', 'GET /api/invoices/:id handler', 'getInvoice')).toBe(true);
    expect(edge('handles', 'POST /api/invoices', 'requireAuth')).toBe(true);
    expect(edge('handles', 'POST /api/invoices', 'createInvoice')).toBe(true);
    expect(edge('handles', 'GET /api/py/health', 'health')).toBe(true);
    // A handler wrapped in catchAsync(async (req, res) => {...}) is still found.
    expect(edge('handles', 'GET /api/health', 'GET /api/health handler')).toBe(true);
    expect(edge('calls', 'run_job', 'start')).toBe(true);
  });

  it('is deterministic', () => {
    const again = scanRepo(fixture);
    expect(JSON.stringify(again.graph)).toBe(JSON.stringify(graph));
    expect(JSON.stringify(again.findings)).toBe(JSON.stringify(findings));
  });
});
