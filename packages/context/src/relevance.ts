import type { GraphNode } from '@codeatlas/core';
import { bm25 } from './lexical';
import { pageRank, ranked, weightedGraph } from './rank';
import { isCode, type Ctx } from './symbols';

export interface Relevant {
  node: GraphNode;
  score: number;
  /** Query words this code matched by name, comment or body; empty when it was reached only through the graph. */
  matched: string[];
  /** Why it is here: a word match, a graph neighbour of matches, or both. */
  via: 'words' | 'graph' | 'both';
}

export interface RelevanceOptions {
  /** How many top lexical matches seed the graph walk. Default 20. */
  seeds?: number;
  /** Reciprocal-rank-fusion constant. Default 60 (Cormack et al.). */
  rrfK?: number;
  /** Extra edges, e.g. co-change from history, added to the walk. */
  extraEdges?: Array<{ from: string; to: string; weight: number }>;
}

/**
 * Which code a task is about. Two independent signals, fused by reciprocal rank:
 * - words: BM25F over names, declarations, doc comments, paths and body identifiers;
 * - structure: personalized PageRank seeded by the best word matches, which lifts the code they call, are called by or
 *   share a file with, so a task phrased in other words still reaches the code that does the work.
 */
export function relevance(ctx: Ctx, task: string, options: RelevanceOptions = {}): Relevant[] {
  const lex = bm25(ctx, task);
  if (lex.length === 0) return [];
  const k = options.rrfK ?? 60;
  const top = lex.slice(0, options.seeds ?? 20);
  const g = weightedGraph(ctx, options.extraEdges ?? []);
  const pr = pageRank(g, { seeds: new Map(top.map((x) => [x.id, x.score])) });
  const code = new Set(ctx.index.graph.nodes.filter((n) => isCode(n)).map((n) => n.id));
  const walk = ranked(g, pr, (id) => code.has(id));
  const lexRank = new Map(lex.map((x, i) => [x.id, i + 1]));
  const walkRank = new Map(walk.map((x, i) => [x.id, i + 1]));
  const matched = new Map(lex.map((x) => [x.id, x.matched]));
  // Only code the walk actually reached (score above the uniform floor) counts as a graph signal.
  const floor = 1 / Math.max(1, g.ids.length);
  const reached = new Set(walk.filter((x) => x.score > floor * 0.01).map((x) => x.id));
  const out: Relevant[] = [];
  for (const id of code) {
    const a = lexRank.get(id);
    const b = reached.has(id) ? walkRank.get(id) : undefined;
    if (a === undefined && b === undefined) continue;
    const score = (a ? 1 / (k + a) : 0) + (b ? 1 / (k + b) : 0);
    out.push({ node: ctx.index.byId.get(id)!, score, matched: matched.get(id) ?? [], via: a && b ? 'both' : a ? 'words' : 'graph' });
  }
  return out.sort((x, y) => y.score - x.score || (x.node.id < y.node.id ? -1 : 1));
}
