import { mergeGraphs, type Graph, type GraphEdge, type GraphNode } from '@codeatlas/core';

const segments = (p: string): string[] => p.split('/').filter(Boolean);
const isParam = (s: string): boolean => s.startsWith(':');
const segmentsMatch = (a: string, b: string): boolean => a === b || isParam(a) || isParam(b);
const methodsMatch = (route: string, endpoint: string): boolean => route === 'ALL' || route === endpoint;

const sameLength = (r: string[], e: string[]): boolean =>
  r.length === e.length && r.every((s, i) => segmentsMatch(s, e[i]));

/** Route segments equal the tail of the client path (mount prefix such as `/api` unknown). */
const tailMatch = (r: string[], e: string[]): boolean =>
  r.length < e.length &&
  r.some((s) => !isParam(s)) &&
  r.every((s, i) => segmentsMatch(s, e[e.length - r.length + i]));

/**
 * Links client call sites (`endpoint` nodes) to server `route` nodes by method and path.
 *  - full path match, exactly one route: `inferred`
 *  - full path match, several routes: `heuristic` (ambiguous)
 *  - only the tail of the client path matches (router mount prefix unknown): `heuristic`
 * Nothing is linked when no route fits, so the gap stays visible as an unmatched endpoint.
 */
export function linkHttp(graph: Graph): Graph {
  const routes = graph.nodes.filter((n) => n.kind === 'route');
  const endpoints = graph.nodes.filter((n) => n.kind === 'endpoint');
  const added: GraphEdge[] = [];

  const pathsOf = (r: GraphNode): string[][] => {
    const all = r.meta?.paths;
    return (Array.isArray(all) ? all : [String(r.meta?.path ?? '')]).map(segments);
  };

  for (const ep of endpoints) {
    if (ep.meta?.external) continue; // names another host: nothing in this project answers it
    const method = String(ep.meta?.method ?? 'GET');
    const eSegs = segments(String(ep.meta?.path ?? ''));
    const candidates = routes.filter((r) => methodsMatch(String(r.meta?.method ?? ''), method));

    const full = candidates.filter((r) => pathsOf(r).some((segs) => sameLength(segs, eSegs)));
    let matches: GraphNode[] = full;
    let confidence: GraphEdge['confidence'] = full.length === 1 ? 'inferred' : 'heuristic';

    if (full.length === 0) {
      const tails = candidates
        .flatMap((r) => pathsOf(r).map((segs) => ({ r, segs })))
        .filter(({ segs }) => tailMatch(segs, eSegs));
      const longest = Math.max(0, ...tails.map((t) => t.segs.length));
      matches = tails.filter((t) => t.segs.length === longest).map((t) => t.r);
      confidence = 'heuristic';
    }

    for (const route of matches) {
      added.push({
        from: ep.id,
        to: route.id,
        kind: 'http-calls',
        confidence,
        evidence: ep.loc,
        label: confidence === 'heuristic' ? 'path suffix or ambiguous match' : 'path match',
      });
    }
  }

  return mergeGraphs(graph.root, [graph, { ...graph, nodes: [], edges: added }]);
}
