import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { fsSource, scanRepo } from '@codeatlas/engine';
import { areas, bestPartition, louvain, makeCtx, modularity, zoom, type Net } from '../src/index';

/** Planted partition: `groups` cliques of `size` nodes, joined by a single weak edge between neighbouring cliques. */
function planted(groups: number, size: number): { net: Net; truth: number[] } {
  const n = groups * size;
  const adj = Array.from({ length: n }, () => new Map<number, number>());
  const link = (a: number, b: number, w: number) => { adj[a].set(b, w); adj[b].set(a, w); };
  for (let g = 0; g < groups; g += 1) for (let i = 0; i < size; i += 1) for (let j = i + 1; j < size; j += 1) link(g * size + i, g * size + j, 1);
  for (let g = 0; g + 1 < groups; g += 1) link(g * size, (g + 1) * size, 0.2);
  return { net: { n, adj }, truth: Array.from({ length: n }, (_, i) => Math.floor(i / size)) };
}

const sameGrouping = (a: number[], b: number[]) => a.every((x, i) => a.every((y, j) => (x === y) === (b[i] === b[j])));

describe('Louvain', () => {
  it('recovers planted communities from a single-node start', () => {
    const { net, truth } = planted(4, 6);
    expect(sameGrouping(louvain(net), truth)).toBe(true);
  });
  it('never ends below the seed, and the best of seeded and unseeded recovers the truth from a wrong seed', () => {
    const { net, truth } = planted(3, 5);
    const badSeed = truth.map((_, i) => i % 2);
    expect(modularity(net, louvain(net, badSeed))).toBeGreaterThanOrEqual(modularity(net, badSeed));
    expect(sameGrouping(bestPartition(net, badSeed), truth)).toBe(true);
  });
  it('keeps a good seed', () => {
    const { net, truth } = planted(3, 5);
    expect(sameGrouping(bestPartition(net, truth), truth)).toBe(true);
  });
  it('is deterministic', () => {
    const { net } = planted(5, 4);
    expect(louvain(net)).toEqual(louvain(net));
  });
});

describe('areas and zoom on a real scan', () => {
  const dir = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
  const ctx = makeCtx(scanRepo(dir).graph, fsSource(dir));
  it('puts every non-test file in exactly one area', () => {
    const all = areas(ctx).flatMap((a) => a.files);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(ctx.index.graph.nodes.filter((n) => n.kind === 'file').length);
  });
  it('drills down: areas, then files, then a file outline, then a skeleton', () => {
    const top = zoom(ctx).text;
    expect(top).toMatch(/area:1 /);
    const area = areas(ctx).find((a) => a.files.includes('server/handlers.js'))!;
    expect(zoom(ctx, area.id).text).toContain('server/handlers.js');
    expect(zoom(ctx, 'server/handlers.js').text).toContain('function getInvoice(id)');
    expect(zoom(ctx, 'createInvoice').text).toContain('skeleton');
  });
});
