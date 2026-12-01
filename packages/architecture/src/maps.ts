import { indexGraph, type EdgeKind, type Graph, type GraphIndex, type GraphNode } from '@codeatlas/core';
import { isExcluded } from './derive';
import type { Diagram, DiagramEdge, DiagramNode } from './model';

/** Which way to look from the starting point. `callees`: what it uses. `callers`: what depends on it. */
export type MapDirection = 'callees' | 'callers' | 'both';

export interface MapOptions {
  direction?: MapDirection;
  /** How many steps away to look. Default 2. */
  hops?: number;
  /** Most nodes drawn besides the start. Default 40. */
  cap?: number;
  /** An index of the graph, when the caller already has one. */
  index?: GraphIndex;
}

/** Something a map can start from. */
export interface MapTarget {
  id: string;
  name: string;
  file: string;
  line: number;
  /** How many links it has: bigger means a more interesting map. */
  links: number;
}

const byLinks = (a: MapTarget, b: MapTarget): number => b.links - a.links || (`${a.file}:${a.name}` < `${b.file}:${b.name}` ? -1 : 1);

function targets(graph: Graph, index: GraphIndex, node: (n: GraphNode) => boolean, kind: EdgeKind, limit: number): MapTarget[] {
  const linked = (id: string): number =>
    (index.out.get(id) ?? []).filter((e) => e.kind === kind && node(index.byId.get(e.to)!)).length +
    (index.inn.get(id) ?? []).filter((e) => e.kind === kind && node(index.byId.get(e.from)!)).length;
  return graph.nodes
    .filter((n) => node(n))
    .map((n) => ({ id: n.id, name: n.name, file: n.loc?.file ?? n.name, line: n.loc?.startLine ?? 1, links: linked(n.id) }))
    .filter((t) => t.links > 0)
    .sort(byLinks)
    .slice(0, limit);
}

const isFunction = (n: GraphNode | undefined): boolean => n?.kind === 'function' && Boolean(n.loc) && n.meta?.anonymous !== true && !isExcluded(n.loc!.file);
const isFile = (n: GraphNode | undefined): boolean => n?.kind === 'file' && !isExcluded(n.name);

/** Named functions that call, or are called by, other functions: the starting points for call maps. Most connected first. */
export const listFunctions = (graph: Graph, index = indexGraph(graph), limit = 500): MapTarget[] => targets(graph, index, isFunction, 'calls', limit);

/** Files that import, or are imported by, other files: the starting points for import maps. Most connected first. */
export const listFiles = (graph: Graph, index = indexGraph(graph), limit = 500): MapTarget[] => targets(graph, index, isFile, 'imports', limit);

const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

function neighbourhood(graph: Graph, startId: string, kind: EdgeKind, keep: (n: GraphNode | undefined) => boolean, options: MapOptions): { start: GraphNode; nodes: GraphNode[]; edges: DiagramEdge[]; truncated: number } | undefined {
  const index = options.index ?? indexGraph(graph);
  const start = index.byId.get(startId);
  if (!start || !keep(start)) return undefined;
  const { reached, truncated } = index.reach(startId, {
    direction: options.direction ?? 'both',
    kinds: [kind],
    hops: options.hops ?? 2,
    cap: options.cap ?? 40,
    skip: (n) => !keep(n),
  });
  const nodes = [start, ...reached.map((r) => r.node)];
  const inside = new Set(nodes.map((n) => n.id));
  // Every link between the nodes drawn, not only the ones the walk took, so shared helpers show as the junctions they are.
  const seen = new Set<string>();
  const edges: DiagramEdge[] = [];
  for (const n of nodes) {
    for (const e of index.out.get(n.id) ?? []) {
      const key = `${e.from}|${e.to}`;
      if (e.kind !== kind || !inside.has(e.to) || e.from === e.to || seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: e.from, to: e.to, style: e.confidence === 'exact' && e.label !== 'lazy' && e.label !== 'deferred' ? 'solid' : 'dashed', ...(e.label === 'lazy' || e.label === 'deferred' ? { label: e.label } : {}) });
    }
  }
  return { start, nodes, edges, truncated };
}

const more = (n: number): string => (n > 0 ? ` (+${n} more not shown)` : '');

/** The functions around one function: what it calls, what calls it, or both. Dashed lines are calls the scan was less sure of. */
export function callMapDiagram(graph: Graph, functionId: string, options: MapOptions = {}): Diagram | undefined {
  const found = neighbourhood(graph, functionId, 'calls', isFunction, options);
  if (!found) return undefined;
  const nodes: DiagramNode[] = found.nodes.map((n) => ({
    id: n.id,
    title: n.name,
    subtitle: `${base(n.loc!.file)}:${n.loc!.startLine}`,
    kind: n.id === functionId ? 'container' : 'component',
  }));
  const way = { callees: 'calls', callers: 'is called by', both: 'calls and is called by' }[options.direction ?? 'both'];
  return { type: 'graph', title: `${found.start.name} ${way}${more(found.truncated)}`, nodes, edges: found.edges, legend: ['arrow: "calls"', 'dashed: a call the scan was less sure of', 'blue bar: the function you picked'] };
}

/** The files around one file: what it imports, what imports it, or both. A line labelled lazy or deferred does not run when the file loads. */
export function importMapDiagram(graph: Graph, fileId: string, options: MapOptions = {}): Diagram | undefined {
  const found = neighbourhood(graph, fileId, 'imports', isFile, options);
  if (!found) return undefined;
  const nodes: DiagramNode[] = found.nodes.map((n) => ({
    id: n.id,
    title: base(n.name),
    subtitle: n.name.includes('/') ? n.name.slice(0, n.name.lastIndexOf('/')) : undefined,
    kind: n.id === fileId ? 'container' : 'component',
  }));
  const way = { callees: 'imports', callers: 'is imported by', both: 'imports and is imported by' }[options.direction ?? 'both'];
  return { type: 'graph', title: `${base(found.start.name)} ${way}${more(found.truncated)}`, nodes, edges: found.edges, legend: ['arrow: "imports"', 'dashed: lazy or deferred import', 'blue bar: the file you picked'] };
}
