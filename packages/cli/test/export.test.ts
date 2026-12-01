import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanRepo } from '@codeatlas/engine';
import { buildSnapshot, inlineViewer } from '../src/export';
import { UI_DIR, ensureUi } from '../src/serve';
import { writeScan } from '../src/results';

const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
let home = '';
let results = '';

beforeAll(() => {
  expect(ensureUi()).toBe(true);
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-export-test-'));
  results = path.join(home, 'scan');
  writeScan(results, fixture, scanRepo(fixture));
}, 60_000);
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('buildSnapshot', () => {
  it('embeds the structure and the source, with no trace of where the project lives', () => {
    const { snapshot, sourceFiles } = buildSnapshot(results, { includeSource: true });
    expect(sourceFiles).toBeGreaterThan(0);
    expect(Object.keys(snapshot.sources!)).toContain('admin_ui/badge.js');
    expect(snapshot.shared.source).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain(fixture);
    expect(snapshot.api.meta).toMatchObject({ root: 'fullstack', project: 'fullstack' });
    expect(snapshot.api.triage).toEqual({});
  });

  it('can leave the source out', () => {
    const { snapshot, sourceFiles } = buildSnapshot(results, { includeSource: false });
    expect(sourceFiles).toBe(0);
    expect(snapshot.sources).toBeUndefined();
    expect(snapshot.shared.source).toBe(false);
  });

  it('is deterministic for a given time', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(JSON.stringify(buildSnapshot(results, { includeSource: true, now }).snapshot)).toBe(JSON.stringify(buildSnapshot(results, { includeSource: true, now }).snapshot));
  });

  it('says plainly when there is no scan', () => {
    expect(() => buildSnapshot(path.join(home, 'nothing'), { includeSource: true })).toThrow(/No scan found/);
  });
});

describe('inlineViewer', () => {
  let html = '';
  beforeAll(() => {
    html = inlineViewer(UI_DIR, buildSnapshot(results, { includeSource: true }).snapshot);
  });

  it('is one file: nothing is loaded from elsewhere', () => {
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+href=/);
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
    expect(css).not.toMatch(/url\((?!data:)/);
  });

  it('keeps the data readable even when the code contains </script>', () => {
    const tricky = buildSnapshot(results, { includeSource: true }).snapshot;
    tricky.sources!['admin_ui/badge.js'] = 'const s = "</script><script>alert(1)</script>"; //  ';
    const page = inlineViewer(UI_DIR, tricky);
    const m = /<script type="application\/json" id="codeatlas-snapshot">([\s\S]*?)<\/script>/.exec(page)!;
    expect(JSON.parse(m[1]).sources['admin_ui/badge.js']).toContain('</script><script>alert(1)');
    expect(page.match(/<\/script>/g)!.length).toBe(2);
  });
});

describe('codeatlas export', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CODEATLAS_HOME: home, NO_COLOR: '1' } });

  it('writes one HTML file and warns that the code is in it', () => {
    const out = path.join(home, 'out', 'share.html');
    const r = run('export', fixture, '--out', out);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toContain('id="codeatlas-snapshot"');
    expect(r.stderr + r.stdout).toMatch(/contains the text of \d+ source files/);
  });

  it('with --no-source, says it is structure only', () => {
    const out = path.join(home, 'out', 'plain.html');
    const r = run('export', fixture, '--no-source', '--out', out);
    expect(r.status).toBe(0);
    expect(r.stderr + r.stdout).toMatch(/Structure only/);
    expect(fs.readFileSync(out, 'utf8')).not.toContain('"sources"');
  });

  it('refuses to write inside the project', () => {
    const r = run('export', fixture, '--out', path.join(fixture, 'x.html'));
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(path.join(fixture, 'x.html'))).toBe(false);
  });
});
