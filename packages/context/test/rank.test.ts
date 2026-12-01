import { describe, expect, it } from 'vitest';
import { memorySource, type Graph, type GraphNode } from '@codeatlas/core';
import { bm25, makeCtx, pageRank, relevance, stem, tokens, weightedGraph } from '../src/index';

const fn = (id: string, file: string, start = 1, end = 3): GraphNode => ({ id, kind: 'function', name: id.split(':').pop()!, language: 'ts', loc: { file, startLine: start, endLine: end } });

/** The exact answer by Gaussian elimination: r = (1-d)p + d(M r) + d·(dangling mass)·p, with sum(r) = 1. */
function exactPageRank(g: ReturnType<typeof weightedGraph>, p: number[], d: number): number[] {
  const n = g.ids.length;
  // A r = b, A = I - d M - d p·danglingᵀ
  const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let j = 0; j < n; j += 1) {
    if (g.strength[j] === 0) for (let i = 0; i < n; i += 1) A[i][j] -= d * p[i];
    else for (const [i, w] of g.neighbours[j]) A[i][j] -= (d * w) / g.strength[j];
  }
  const b = p.map((x) => (1 - d) * x);
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k += 1) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((x, i) => x / A[i][i]);
}

describe('personalized PageRank', () => {
  // a -> b -> c, a -> c (heuristic), d alone (dangling)
  const graph: Graph = {
    version: 1, root: '/x',
    nodes: [fn('f:a', 'x.ts'), fn('f:b', 'y.ts'), fn('f:c', 'z.ts'), fn('f:d', 'w.ts')],
    edges: [
      { from: 'f:a', to: 'f:b', kind: 'calls', confidence: 'exact' },
      { from: 'f:b', to: 'f:c', kind: 'calls', confidence: 'exact' },
      { from: 'f:a', to: 'f:c', kind: 'calls', confidence: 'heuristic' },
    ],
  };
  const ctx = makeCtx(graph, memorySource({}));
  const g = weightedGraph(ctx);

  it('matches the exact linear-algebra solution, uniform and seeded', () => {
    const n = g.ids.length;
    for (const seeds of [undefined, new Map([['f:a', 1]])]) {
      const r = pageRank(g, { seeds, tolerance: 1e-12, maxIterations: 1000 });
      const p = g.ids.map((id) => (seeds ? (seeds.get(id) ?? 0) : 1 / n));
      const exact = exactPageRank(g, p, 0.85);
      g.ids.forEach((_, i) => expect(r[i]).toBeCloseTo(exact[i], 9));
    }
  });

  it('is a probability distribution and deterministic', () => {
    const r = pageRank(g, { seeds: new Map([['f:b', 2], ['f:c', 1]]) });
    expect(r.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
    expect([...pageRank(g, { seeds: new Map([['f:b', 2], ['f:c', 1]]) })]).toEqual([...r]);
  });

  it('weights exact links above heuristic ones', () => {
    const r = pageRank(g, { seeds: new Map([['f:a', 1]]) });
    expect(r[g.index.get('f:b')!]).toBeGreaterThan(0);
    const ab = g.neighbours[g.index.get('f:a')!].find(([j]) => g.ids[j] === 'f:b')![1];
    const ac = g.neighbours[g.index.get('f:a')!].find(([j]) => g.ids[j] === 'f:c')![1];
    expect(ab).toBeGreaterThan(ac);
  });
});

describe('BM25F', () => {
  const files = {
    'src/invoices.ts': 'export function createInvoice(body) {\n  return save(body);\n}\n',
    'src/users.ts': '/** Hash a password with bcrypt. */\nexport function storeUser(user) {\n  return user;\n}\n',
    'src/common.ts': 'export function save(record) {\n  // invoice invoice invoice\n  return record;\n}\n',
  };
  const graph: Graph = {
    version: 1, root: '/x',
    nodes: [fn('f:createInvoice', 'src/invoices.ts'), fn('f:storeUser', 'src/users.ts', 2, 4), fn('f:save', 'src/common.ts')],
    edges: [{ from: 'f:createInvoice', to: 'f:save', kind: 'calls', confidence: 'exact' }],
  };
  const ctx = makeCtx(graph, memorySource(files));

  it('splits identifiers and stems', () => {
    expect(tokens('createInvoice HTTPServer user_ids')).toEqual(['create', 'invoice', 'http', 'server', 'user', 'ids']);
    for (const [plural, one] of [['invoices', 'invoice'], ['boxes', 'box'], ['matches', 'match'], ['queries', 'query'], ['orders', 'order'], ['status', 'status'], ['class', 'class']]) expect(stem(plural)).toBe(stem(one));
    expect(stem('invoices')).toBe('invoice');
    expect(stem('hashing')).toBe('hash');
  });

  it('ranks a name match above body mentions, and finds doc comments', () => {
    const r = bm25(ctx, 'invoices');
    expect(r[0].id).toBe('f:createInvoice');
    expect(r.map((x) => x.id)).toContain('f:save');
    expect(bm25(ctx, 'password hashing')[0].id).toBe('f:storeUser');
  });

  it('fuses words with structure: a callee of the match is reached even without the word', () => {
    const r = relevance(ctx, 'create');
    expect(r[0].node.id).toBe('f:createInvoice');
    const save = r.find((x) => x.node.id === 'f:save');
    expect(save?.via).toBe('graph');
    expect(r.find((x) => x.node.id === 'f:storeUser')).toBeUndefined();
  });
});
