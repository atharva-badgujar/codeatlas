import { describe, expect, it } from 'vitest';
import { indexGraph, type EdgeKind, type Graph, type GraphNode, type NodeKind } from '../src/index';

const node = (id: string, kind: NodeKind = 'function'): GraphNode => ({ id, kind, name: id });
const edge = (from: string, to: string, kind: EdgeKind = 'calls') => ({ from, to, kind, confidence: 'exact' as const });
const graph = (nodes: GraphNode[], edges: ReturnType<typeof edge>[]): Graph => ({ version: 1, root: '/x', nodes, edges });

// a -> b -> c -> d, plus b -> u (unknown) and a stray edge to a node that is not in the graph
const chain = graph(
  [node('a'), node('b'), node('c'), node('d'), node('u', 'unknown')],
  [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('b', 'u'), edge('b', 'ghost')],
);
const ids = (r: { reached: Array<{ node: GraphNode }> }): string[] => r.reached.map((x) => x.node.id);

describe('indexGraph().reach', () => {
  const index = indexGraph(chain);

  it('follows callees breadth-first and reports distance', () => {
    const r = index.reach('a', { direction: 'callees', kinds: ['calls'], hops: 3 });
    expect(r.reached.map((x) => [x.node.id, x.hops])).toEqual([['b', 1], ['c', 2], ['u', 2], ['d', 3]]);
    expect(r.start?.id).toBe('a');
  });

  it('follows callers backwards and says which way each step went', () => {
    const r = index.reach('c', { direction: 'callers', kinds: ['calls'], hops: 5 });
    expect(r.reached.map((x) => [x.node.id, x.direction])).toEqual([['b', 'callers'], ['a', 'callers']]);
  });

  it('visits callees before callers when going both ways', () => {
    const r = index.reach('b', { direction: 'both', kinds: ['calls'], hops: 1 });
    expect(ids(r)).toEqual(['c', 'u', 'a']);
  });

  it('respects the hop limit and never includes the start', () => {
    expect(ids(index.reach('a', { direction: 'callees', kinds: ['calls'], hops: 1 }))).toEqual(['b']);
    expect(ids(index.reach('a', { direction: 'callees', kinds: ['calls'], hops: 0 }))).toEqual([]);
  });

  it('only follows the requested edge kinds', () => {
    const g = indexGraph(graph([node('a'), node('b'), node('c')], [edge('a', 'b', 'references'), edge('b', 'c', 'calls')]));
    expect(ids(g.reach('a', { direction: 'callees', kinds: ['calls'], hops: 3 }))).toEqual([]);
    expect(ids(g.reach('a', { direction: 'callees', kinds: ['calls', 'references'], hops: 3 }))).toEqual(['b', 'c']);
  });

  it('skips nodes the caller rules out, and nodes missing from the graph', () => {
    const r = index.reach('a', { direction: 'callees', kinds: ['calls'], hops: 3, skip: (n) => n.kind === 'unknown' });
    expect(ids(r)).toEqual(['b', 'c', 'd']);
  });

  it('terminates on cycles', () => {
    const g = indexGraph(graph([node('a'), node('b')], [edge('a', 'b'), edge('b', 'a')]));
    expect(ids(g.reach('a', { direction: 'both', kinds: ['calls'], hops: 10 }))).toEqual(['b']);
  });

  it('counts what the cap cut off', () => {
    const r = index.reach('a', { direction: 'callees', kinds: ['calls'], hops: 3, cap: 2 });
    expect(ids(r)).toEqual(['b', 'c']);
    expect(r.truncated).toBe(2);
  });

  it('lets pass-through nodes ride along without using up a hop', () => {
    // client endpoint -> route -> handler -> helper: from the helper, the route and the client call are one step away
    const g = indexGraph(
      graph(
        [node('helper'), node('handler'), node('route', 'route'), node('client', 'endpoint'), node('page')],
        [edge('handler', 'helper'), edge('route', 'handler', 'handles'), edge('client', 'route', 'http-calls'), edge('page', 'client')],
      ),
    );
    const kinds: EdgeKind[] = ['calls', 'handles', 'http-calls'];
    const plain = g.reach('helper', { direction: 'callers', kinds, hops: 2 });
    expect(ids(plain)).toEqual(['handler', 'route']);
    const through = g.reach('helper', { direction: 'callers', kinds, hops: 2, passThrough: ['route', 'endpoint'] });
    expect(through.reached.map((x) => [x.node.id, x.hops])).toEqual([['handler', 1], ['route', 2], ['client', 2], ['page', 2]]);
  });

  it('exposes the adjacency maps in graph order', () => {
    expect(index.out.get('b')?.map((e) => e.to)).toEqual(['c', 'u', 'ghost']);
    expect(index.inn.get('b')?.map((e) => e.from)).toEqual(['a']);
    expect(index.byId.get('a')).toBe(chain.nodes[0]);
  });
});
