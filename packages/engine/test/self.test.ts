import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanRepo } from '../src/index';

// codeatlas scanning its own source (dogfooding). Facts here must hold as the code evolves; if one
// breaks, either the tool regressed or the code deliberately changed.
const packages = fileURLToPath(new URL('../../', import.meta.url));
const { graph, findings, warnings } = scanRepo(packages);
const nameOf = (id: string): string => graph.nodes.find((n) => n.id === id)?.name ?? id;

describe('codeatlas scanning itself', () => {
  it('scans TypeScript, JavaScript and Python without warnings', () => {
    expect(warnings).toEqual([]);
    const langs = new Set(graph.nodes.filter((n) => n.kind === 'file').map((n) => n.language));
    expect(langs).toEqual(new Set(['ts', 'js', 'py']));
  });

  it('has no circular imports between its own files', () => {
    expect(findings.filter((f) => f.kind === 'import-cycle')).toEqual([]);
  });

  it('follows imports across workspace packages (engine -> detectors)', () => {
    const edge = graph.edges.find(
      (e) => e.kind === 'imports' && e.from === 'file:engine/src/index.ts' && e.to === 'file:detectors/src/index.ts',
    );
    expect(edge?.confidence).toBe('exact');
  });

  it('resolves a call across packages (scanRepo -> runDetectors)', () => {
    const hit = graph.edges.some(
      (e) => e.kind === 'calls' && e.confidence === 'exact' && nameOf(e.from) === 'scanRepo' && nameOf(e.to) === 'runDetectors',
    );
    expect(hit).toBe(true);
  });

  it('recognises the viewer’s own node:http routes and links the UI to them', () => {
    const routes = graph.nodes.filter((n) => n.kind === 'route').map((n) => n.name);
    expect(routes).toEqual(expect.arrayContaining(['ALL /api/graph', 'ALL /api/findings', 'ALL /api/meta', 'ALL /api/source']));
    expect(findings.filter((f) => f.kind === 'unmatched-endpoint')).toEqual([]);
  });

  it('does not report library calls such as path.join as unresolved', () => {
    const unknowns = graph.nodes.filter((n) => n.kind === 'unknown').map((n) => n.name);
    expect(unknowns.filter((n) => /^(path|fs|crypto|http)\./.test(n))).toEqual([]);
  });
});
