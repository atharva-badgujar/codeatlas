import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fsSource, scanRepo } from '@codeatlas/engine';
import { containersDiagram, deriveArchitecture, flowDiagram, listRoutes, renderMarkdown, renderSvg } from '../src/index';

// The real scan of the fullstack fixture: a React client, a Node server, a Python service, two external APIs.
const root = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const scan = scanRepo(root);
const arch = deriveArchitecture(scan.graph, scan.findings, fsSource(root), { name: 'fullstack' });

describe('architecture of fixtures/fullstack', () => {
  it('finds each app as a container', () => {
    const byName = Object.fromEntries(arch.containers.map((c) => [c.name, c.kind]));
    expect(byName).toMatchObject({ client: 'client', server: 'backend', py: 'backend' });
  });

  it('connects the client to the server and the Python service over HTTP', () => {
    const http = arch.relations.filter((r) => r.kind === 'http' && r.from === 'container:client');
    expect(http.find((r) => r.to === 'container:server')?.examples).toContain('GET /api/invoices');
    expect(http.find((r) => r.to === 'container:py')?.examples).toEqual(['GET /api/py/health']);
  });

  it('names the third-party hosts the client calls', () => {
    expect(arch.externals.map((x) => x.name)).toEqual(expect.arrayContaining(['www.googleapis.com']));
  });

  it('draws every route as a flow and renders it', () => {
    const routes = listRoutes(scan.graph);
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) expect(renderSvg(flowDiagram(scan.graph, r.id, { name: 'fullstack' })!)).toMatch(/^<svg /);
  });

  it('produces the same document twice', () => {
    expect(renderMarkdown(arch, scan.graph)).toBe(renderMarkdown(deriveArchitecture(scan.graph, scan.findings, fsSource(root), { name: 'fullstack' }), scan.graph));
    expect(renderSvg(containersDiagram(arch))).toMatch(/^<svg /);
  });
});

describe('architecture of this repository', () => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  const self = scanRepo(repo);
  const own = deriveArchitecture(self.graph, self.findings, fsSource(repo), { name: 'codeatlas' });

  it('leaves test fixtures out', () => {
    expect(own.containers.some((c) => c.path === 'fixtures')).toBe(false);
  });

  it('shows core as the package everything depends on', () => {
    const into = (id: string) => own.relations.filter((r) => r.kind === 'imports' && r.to === id).map((r) => r.from);
    expect(into('container:packages/core')).toEqual(expect.arrayContaining(['container:packages/engine', 'container:packages/review', 'container:packages/cli']));
  });

  it('reports no import cycle between packages', () => {
    expect(own.relations.filter((r) => r.cycle)).toEqual([]);
  });
});
