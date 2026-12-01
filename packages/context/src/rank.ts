import type { Confidence, EdgeKind, GraphNode } from '@codeatlas/core';
import type { Ctx } from './symbols';

/** How strongly one edge ties two pieces of code together, for ranking. Run-time links count more than structure. */
export const KIND_WEIGHT: Record<EdgeKind, number> = { calls: 1, handles: 1, 'http-calls': 0.9, data: 0.8, references: 0.6, imports: 0.3 };
export const CONFIDENCE_WEIGHT: Record<Confidence, number> = { exact: 1, inferred: 0.7, heuristic: 0.3 };
/** A function and the file it sits in: lets rank flow through file imports into the code inside. */
const CONTAINS_WEIGHT = 0.5;

/** Weighted undirected adjacency over the graph, as arrays indexed by a sorted node order. Built once per Ctx. */
export interface WeightedGraph {
  ids: string[];
  index: Map<string, number>;
  /** neighbours[i] = [j, weight][] */
  neighbours: Array<Array<[number, number]>>;
  /** Sum of weights leaving each node. */
  strength: Float64Array;
}

const cache = new WeakMap<Ctx, WeightedGraph>();

export function weightedGraph(ctx: Ctx, extra: Array<{ from: string; to: string; weight: number }> = []): WeightedGraph {
  if (extra.length === 0) {
    const hit = cache.get(ctx);
    if (hit) return hit;
  }
  const nodes = ctx.index.graph.nodes.filter((n) => n.kind !== 'unknown');
  const ids = nodes.map((n) => n.id).sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const acc: Array<Map<number, number>> = ids.map(() => new Map());
  const link = (a: string, b: string, w: number): void => {
    const i = index.get(a);
    const j = index.get(b);
    if (i === undefined || j === undefined || i === j || w <= 0) return;
    acc[i].set(j, (acc[i].get(j) ?? 0) + w);
    acc[j].set(i, (acc[j].get(i) ?? 0) + w);
  };
  for (const e of ctx.index.graph.edges) link(e.from, e.to, KIND_WEIGHT[e.kind] * CONFIDENCE_WEIGHT[e.confidence]);
  for (const n of nodes) if (n.kind !== 'file' && n.loc) link(`file:${n.loc.file}`, n.id, CONTAINS_WEIGHT);
  for (const x of extra) link(x.from, x.to, x.weight);
  const neighbours = acc.map((m) => [...m].sort((a, b) => a[0] - b[0]));
  const strength = Float64Array.from(neighbours.map((ns) => ns.reduce((s, [, w]) => s + w, 0)));
  const g = { ids, index, neighbours, strength };
  if (extra.length === 0) cache.set(ctx, g);
  return g;
}

export interface RankOptions {
  /** Where the random walk restarts, with weights. Empty: uniform, which gives global importance. */
  seeds?: Map<string, number>;
  damping?: number;
  tolerance?: number;
  maxIterations?: number;
}

/**
 * Personalized PageRank by power iteration: the stationary probability of a walk that follows weighted edges with
 * probability `damping` and jumps back to the seeds otherwise. Mass at nodes with no edges returns to the seeds, so the
 * scores always sum to 1. Deterministic: fixed node order, fixed iteration.
 */
export function pageRank(g: WeightedGraph, options: RankOptions = {}): Float64Array {
  const n = g.ids.length;
  const d = options.damping ?? 0.85;
  const tol = options.tolerance ?? 1e-6;
  const max = options.maxIterations ?? 100;
  const p = new Float64Array(n);
  let total = 0;
  for (const [id, w] of options.seeds ?? []) {
    const i = g.index.get(id);
    if (i !== undefined && w > 0) { p[i] += w; total += w; }
  }
  if (total === 0) p.fill(1 / n);
  else for (let i = 0; i < n; i += 1) p[i] /= total;

  let r = Float64Array.from(p);
  for (let it = 0; it < max; it += 1) {
    const next = new Float64Array(n);
    let dangling = 0;
    for (let i = 0; i < n; i += 1) {
      if (g.strength[i] === 0) { dangling += r[i]; continue; }
      const share = (d * r[i]) / g.strength[i];
      for (const [j, w] of g.neighbours[i]) next[j] += share * w;
    }
    const restart = 1 - d + d * dangling;
    let diff = 0;
    for (let i = 0; i < n; i += 1) {
      next[i] += restart * p[i];
      diff += Math.abs(next[i] - r[i]);
    }
    r = next;
    if (diff < tol) break;
  }
  return r;
}

/** Scores by node id, for the nodes `keep` accepts, highest first; ties by id. */
export function ranked(g: WeightedGraph, scores: Float64Array, keep: (id: string) => boolean): Array<{ id: string; score: number }> {
  const out: Array<{ id: string; score: number }> = [];
  g.ids.forEach((id, i) => {
    if (keep(id)) out.push({ id, score: scores[i] });
  });
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

/** Global importance of every node (uniform restart): replaces raw caller counts where "what matters most here" is asked. */
export function globalRank(ctx: Ctx): Map<string, number> {
  const g = weightedGraph(ctx);
  const r = pageRank(g);
  return new Map(g.ids.map((id, i) => [id, r[i]]));
}
