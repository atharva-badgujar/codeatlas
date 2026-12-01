import { isTestPath } from '@codeatlas/core';
import { tokens } from './lexical';
import { weightedGraph } from './rank';
import { answer, fileOf, isCode, Meter, type Answer, type Ctx } from './symbols';
import { outline } from './map';
import { readSymbol } from './read';
import { resolve } from './symbols';

/** An undirected weighted graph over plain indices. */
export interface Net {
  n: number;
  adj: Array<Map<number, number>>;
}

/**
 * Louvain modularity maximisation (Blondel et al. 2008): move each node to the neighbouring community that raises
 * modularity most, until nothing moves; then merge each community into one node and repeat. Deterministic: nodes are
 * visited in index order and ties go to the lowest community. `initial` seeds the first partition (for example folders).
 */
export function louvain(net: Net, initial?: number[], resolution = 1): number[] {
  let graph = net;
  let community = initial ? normalise(initial) : Array.from({ length: net.n }, (_, i) => i);
  // For every original node, the node standing for it in the current (aggregated) graph.
  let toCurrent = Array.from({ length: net.n }, (_, i) => i);
  for (let level = 0; level < 20; level += 1) {
    const { community: moved, improved } = localMoves(graph, community, resolution);
    const ids = normalise(moved);
    toCurrent = toCurrent.map((c) => ids[c]);
    const k = ids.reduce((m, x) => Math.max(m, x), -1) + 1;
    // Level 0 always aggregates, so a seed partition is applied even when no node moves.
    if ((level > 0 && !improved) || (level > 0 && k === graph.n)) break;
    const adj = Array.from({ length: k }, () => new Map<number, number>());
    for (let i = 0; i < graph.n; i += 1) for (const [j, w] of graph.adj[i]) adj[ids[i]].set(ids[j], (adj[ids[i]].get(ids[j]) ?? 0) + w);
    graph = { n: k, adj };
    community = Array.from({ length: k }, (_, i) => i);
  }
  return normalise(toCurrent);
}

function normalise(c: number[]): number[] {
  const map = new Map<number, number>();
  return c.map((x) => {
    if (!map.has(x)) map.set(x, map.size);
    return map.get(x)!;
  });
}

function localMoves(g: Net, start: number[], resolution: number): { community: number[]; improved: boolean } {
  const community = [...start];
  const degree = g.adj.map((m) => [...m.values()].reduce((s, w) => s + w, 0));
  const m2 = degree.reduce((s, d) => s + d, 0); // 2m
  if (m2 === 0) return { community, improved: false };
  const tot = new Map<number, number>();
  for (let i = 0; i < g.n; i += 1) tot.set(community[i], (tot.get(community[i]) ?? 0) + degree[i]);
  let improved = false;
  for (let pass = 0; pass < 50; pass += 1) {
    let moved = false;
    for (let i = 0; i < g.n; i += 1) {
      const own = community[i];
      const links = new Map<number, number>();
      for (const [j, w] of g.adj[i]) if (j !== i) links.set(community[j], (links.get(community[j]) ?? 0) + w);
      tot.set(own, tot.get(own)! - degree[i]);
      // Gain of joining c: k_i,in(c) - resolution * tot(c) * k_i / 2m (constant factors dropped).
      const gain = (c: number) => (links.get(c) ?? 0) - (resolution * (tot.get(c) ?? 0) * degree[i]) / m2;
      let best = own;
      let bestGain = gain(own);
      for (const c of [...links.keys()].sort((a, b) => a - b)) {
        const x = gain(c);
        if (x > bestGain + 1e-12) { best = c; bestGain = x; }
      }
      tot.set(best, (tot.get(best) ?? 0) + degree[i]);
      if (best !== own) { community[i] = best; moved = true; improved = true; }
    }
    if (!moved) break;
  }
  return { community, improved };
}

/** Louvain from the seed and from scratch; the partition with higher modularity wins (the seed on a tie). */
export function bestPartition(net: Net, seed: number[]): number[] {
  const seeded = louvain(net, seed);
  const free = louvain(net);
  return modularity(net, free) > modularity(net, seeded) + 1e-9 ? free : seeded;
}

/** Newman modularity of a partition, for tests and for saying how clear the areas are. */
export function modularity(net: Net, community: number[]): number {
  const degree = net.adj.map((m) => [...m.values()].reduce((s, w) => s + w, 0));
  const m2 = degree.reduce((s, d) => s + d, 0);
  if (m2 === 0) return 0;
  let q = 0;
  for (let i = 0; i < net.n; i += 1) for (const [j, w] of net.adj[i]) if (community[i] === community[j]) q += w;
  const tot = new Map<number, number>();
  for (let i = 0; i < net.n; i += 1) tot.set(community[i], (tot.get(community[i]) ?? 0) + degree[i]);
  for (const t of tot.values()) q -= (t * t) / m2;
  return q / m2;
}

export interface Area {
  id: string;
  label: string;
  files: string[];
  functions: number;
  /** Most connected files first. */
  top: string[];
}

const cache = new WeakMap<Ctx, Area[]>();

/**
 * The project split into areas of code that work together: files linked by calls, imports and shared data are
 * clustered with Louvain, starting from their top folders so areas stay recognisable. Labelled by the words that are
 * most particular to each area (TF-IDF over file and function names).
 */
export function areas(ctx: Ctx): Area[] {
  const hit = cache.get(ctx);
  if (hit) return hit;
  const files = ctx.index.graph.nodes.filter((n) => n.kind === 'file' && !isTestPath(n.name)).map((n) => n.name).sort();
  const at = new Map(files.map((f, i) => [f, i]));
  const g = weightedGraph(ctx);
  const net: Net = { n: files.length, adj: files.map(() => new Map()) };
  g.ids.forEach((id, i) => {
    const a = at.get(fileOf(ctx.index.byId.get(id)!) ?? '');
    if (a === undefined) return;
    for (const [j, w] of g.neighbours[i]) {
      const other = ctx.index.byId.get(g.ids[j]);
      const b = at.get((other && fileOf(other)) ?? '');
      if (b === undefined || a === b) continue;
      net.adj[a].set(b, (net.adj[a].get(b) ?? 0) + w);
    }
  });
  const top = (f: string) => (f.includes('/') ? f.split('/').slice(0, f.startsWith('packages/') || f.startsWith('apps/') ? 2 : 1).join('/') : '.');
  const folders = [...new Set(files.map(top))].sort();
  const seed = files.map((f) => folders.indexOf(top(f)));
  const membership = bestPartition(net, seed);

  const groups = new Map<number, string[]>();
  membership.forEach((c, i) => groups.set(c, [...(groups.get(c) ?? []), files[i]]));
  // Words per area, then TF-IDF across areas for the label.
  const bags = [...groups.values()].map((members) => {
    const bag = new Map<string, number>();
    for (const f of members) {
      const names = [f.replace(/\.[^.]+$/, ''), ...ctx.index.graph.nodes.filter((n) => isCode(n) && n.loc!.file === f).map((n) => n.name)];
      for (const w of tokens(names.join(' '))) if (w.length > 2 && !['src', 'lib', 'index', 'test', 'packages', 'app', 'apps', 'util', 'utils'].includes(w)) bag.set(w, (bag.get(w) ?? 0) + 1);
    }
    return bag;
  });
  const df = new Map<string, number>();
  for (const b of bags) for (const w of b.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const degree = (f: string) => [...(net.adj[at.get(f)!]?.values() ?? [])].reduce((s, w) => s + w, 0);
  const list: Area[] = [...groups.values()].map((members, k) => {
    const words = [...bags[k]].map(([w, tf]) => ({ w, s: tf * Math.log(1 + bags.length / (df.get(w) ?? 1)) })).sort((a, b) => b.s - a.s || (a.w < b.w ? -1 : 1)).slice(0, 3).map((x) => x.w);
    const sorted = [...members].sort((a, b) => degree(b) - degree(a) || (a < b ? -1 : 1));
    const prefix = commonDir(members);
    return {
      id: '',
      label: `${prefix ? `${prefix}: ` : ''}${words.join(', ') || 'misc'}`,
      files: [...members].sort(),
      functions: ctx.index.graph.nodes.filter((n) => n.kind === 'function' && n.loc && members.includes(n.loc.file)).length,
      top: sorted.slice(0, 5),
    };
  }).sort((a, b) => b.functions - a.functions || (a.files[0] < b.files[0] ? -1 : 1));
  list.forEach((a, i) => { a.id = `area:${i + 1}`; });
  cache.set(ctx, list);
  return list;
}

function commonDir(files: string[]): string {
  if (files.length === 0) return '';
  const parts = files.map((f) => f.split('/').slice(0, -1));
  const first = parts[0];
  let n = 0;
  while (n < first.length && parts.every((p) => p[n] === first[n])) n += 1;
  return first.slice(0, n).join('/');
}

/**
 * One step down a zoom tree: repository → areas → files → functions → skeleton → code. Each level is a few lines with an
 * id for the next, so an agent (or a person) goes only as deep as the question needs.
 */
export function zoom(ctx: Ctx, id?: string): Answer {
  const meter = new Meter(ctx);
  const all = areas(ctx);
  if (!id) {
    const lines = [`${all.length} areas (code that works together, clustered by calls, imports and data; zoom with an area id):`];
    for (const a of all.slice(0, 25)) lines.push(`  ${a.id}  ${a.label}  ${a.files.length} files, ${a.functions} functions  e.g. ${a.top.slice(0, 2).join(', ')}`);
    if (all.length > 25) lines.push(`  … ${all.length - 25} more`);
    return answer(lines.join('\n'), meter);
  }
  const area = all.find((a) => a.id === id);
  if (area) {
    const lines = [`${area.id}  ${area.label}  (zoom into a file path next):`];
    for (const f of area.files.slice(0, 40)) {
      meter.touch(f);
      const fns = ctx.index.graph.nodes.filter((n) => n.kind === 'function' && n.loc?.file === f);
      const routes = ctx.index.graph.nodes.filter((n) => n.kind === 'route' && n.loc?.file === f).length;
      const data = new Set(fns.flatMap((n) => (ctx.index.out.get(n.id) ?? []).filter((e) => e.kind === 'data').map((e) => ctx.index.byId.get(e.to)?.name ?? '')));
      const cx = fns.reduce((s, n) => s + (typeof n.meta?.complexity === 'number' ? n.meta.complexity : 1), 0);
      lines.push(`  ${f}  ${fns.length} fn${routes ? `, ${routes} routes` : ''}${data.size ? `, data: ${[...data].slice(0, 3).join(', ')}` : ''}, complexity ${cx}`);
    }
    if (area.files.length > 40) lines.push(`  … ${area.files.length - 40} more`);
    return answer(lines.join('\n'), meter);
  }
  if (ctx.index.byId.has(`file:${id}`)) return outline(ctx, id);
  const sym = resolve(ctx, id);
  if (sym.length === 1) return readSymbol(ctx, id, { mode: 'skeleton' });
  return answer(`Nothing to zoom into at "${id}". Start with no id for the areas.`, meter);
}
