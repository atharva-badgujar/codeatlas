import { describe, expect, it } from 'vitest';
import { fileId, functionId, type Graph, type GraphEdge, type GraphNode } from '@codeatlas/core';
import { callMapDiagram, importMapDiagram, listFiles, listFunctions, renderMermaid, renderSvg } from '../src/index';

// a -> b -> c, and d -> b: b is the junction. Files x <-> y import each other; z is lonely.
const fn = (name: string, line: number): GraphNode => ({ id: functionId('src/m.ts', name, line), kind: 'function', name, loc: { file: 'src/m.ts', startLine: line, endLine: line + 1 }, language: 'ts', meta: { exported: true } });
const [a, b, c, d] = [fn('a', 1), fn('b', 3), fn('c', 5), fn('d', 7)];
const file = (name: string): GraphNode => ({ id: fileId(name), kind: 'file', name, language: 'ts' });
const call = (from: GraphNode, to: GraphNode, confidence: GraphEdge['confidence'] = 'exact'): GraphEdge => ({ from: from.id, to: to.id, kind: 'calls', confidence });
const imp = (from: string, to: string, label?: string): GraphEdge => ({ from: fileId(from), to: fileId(to), kind: 'imports', confidence: 'exact', ...(label ? { label } : {}) });
const graph: Graph = {
  version: 1,
  root: '/virtual/app',
  nodes: [a, b, c, d, file('src/x.ts'), file('src/y.ts'), file('src/z.ts'), file('test/t.test.ts')],
  edges: [call(a, b), call(b, c, 'heuristic'), call(d, b), imp('src/x.ts', 'src/y.ts'), imp('src/y.ts', 'src/x.ts', 'lazy'), imp('test/t.test.ts', 'src/x.ts')],
};
const titles = (d: ReturnType<typeof callMapDiagram>) => (d?.type === 'graph' ? d.nodes.map((n) => n.title).sort() : []);

describe('call maps', () => {
  it('shows what a function calls, what calls it, or both', () => {
    expect(titles(callMapDiagram(graph, b.id, { direction: 'callees' }))).toEqual(['b', 'c']);
    expect(titles(callMapDiagram(graph, b.id, { direction: 'callers' }))).toEqual(['a', 'b', 'd']);
    expect(titles(callMapDiagram(graph, b.id))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('marks the start, draws unsure calls dashed, and keeps links between the other nodes', () => {
    const map = callMapDiagram(graph, a.id, { hops: 2 })!;
    if (map.type !== 'graph') throw new Error('expected a graph');
    expect(map.nodes.find((n) => n.id === a.id)?.kind).toBe('container');
    expect(map.edges.find((e) => e.to === c.id)?.style).toBe('dashed');
    expect(map.edges.find((e) => e.to === b.id)?.style).toBe('solid');
  });

  it('limits the number of nodes and says how many were left out', () => {
    const map = callMapDiagram(graph, b.id, { cap: 1 })!;
    expect(map.nodes).toHaveLength(2);
    expect(map.title).toContain('+2 more not shown');
  });

  it('is undefined for something that is not a function', () => {
    expect(callMapDiagram(graph, fileId('src/x.ts'))).toBeUndefined();
    expect(callMapDiagram(graph, 'nope')).toBeUndefined();
  });

  it('lists the connected functions, most connected first', () => {
    expect(listFunctions(graph).map((t) => `${t.name}:${t.links}`)).toEqual(['b:3', 'a:1', 'c:1', 'd:1']);
  });

  it('renders to SVG and Mermaid', () => {
    const map = callMapDiagram(graph, b.id)!;
    expect(renderSvg(map)).toMatch(/^<svg /);
    expect(renderMermaid(map)).toMatch(/^flowchart/);
  });
});

describe('import maps', () => {
  it('shows the files around a file, with lazy imports labelled, and leaves tests out', () => {
    const map = importMapDiagram(graph, fileId('src/x.ts'))!;
    if (map.type !== 'graph') throw new Error('expected a graph');
    expect(titles(map)).toEqual(['x.ts', 'y.ts']);
    expect(map.edges.find((e) => e.from === fileId('src/y.ts'))).toMatchObject({ label: 'lazy', style: 'dashed' });
  });

  it('lists only files that import or are imported', () => {
    expect(listFiles(graph).map((t) => t.name)).toEqual(['src/x.ts', 'src/y.ts']);
  });
});
