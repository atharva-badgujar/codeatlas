import { describe, expect, it } from 'vitest';
import { selectWithinBudget, type Candidate } from '../src/index';

const lv = (name: string, cost: number, gain: number) => ({ name, text: name, cost, gain });
const cand = (id: string, relevance: number, sig: number, body: number, covers?: Record<string, number>): Candidate => ({
  id, relevance, levels: [lv('signature', sig, 0.35), lv('body', body, 1)], covers: covers ? new Map(Object.entries(covers)) : undefined,
});

/** Objective value of a selection, computed independently of the optimizer. */
function value(cands: Candidate[], sel: Array<{ id: string; level: { gain: number } }>): number {
  const by = new Map(cands.map((c) => [c.id, c]));
  const cov = new Map<string, number>();
  for (const s of sel) {
    const c = by.get(s.id)!;
    for (const [j, x] of [[s.id, 1] as const, ...(c.covers ?? new Map())]) cov.set(j, Math.max(cov.get(j) ?? 0, x * s.level.gain));
  }
  return [...cov].reduce((v, [j, x]) => v + (by.get(j)?.relevance ?? 0) * x, 0);
}

const cost = (sel: Array<{ level: { cost: number } }>) => sel.reduce((s, x) => s + x.level.cost, 0);

describe('budgeted selection', () => {
  const cands = [cand('a', 1, 10, 200, { b: 0.5 }), cand('b', 0.9, 10, 150), cand('c', 0.5, 10, 40), cand('d', 0.2, 10, 30), cand('e', 0.1, 10, 500)];

  it('never exceeds the budget', () => {
    for (const budget of [0, 5, 10, 25, 60, 120, 250, 400, 1000]) expect(cost(selectWithinBudget(cands, budget))).toBeLessThanOrEqual(budget);
  });

  it('does not get worse with more budget', () => {
    let last = -1;
    for (const budget of [10, 30, 60, 120, 240, 480, 960]) {
      const v = value(cands, selectWithinBudget(cands, budget));
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      last = v;
    }
  });

  it('comes close to the true optimum (brute force over every combination)', () => {
    for (const budget of [45, 120, 260, 420]) {
      let opt = 0;
      const walk = (i: number, sel: Array<{ id: string; level: ReturnType<typeof lv> }>, spent: number): void => {
        if (i === cands.length) { opt = Math.max(opt, value(cands, sel)); return; }
        walk(i + 1, sel, spent);
        for (const l of cands[i].levels as Array<ReturnType<typeof lv>>) if (spent + l.cost <= budget) walk(i + 1, [...sel, { id: cands[i].id, level: l }], spent + l.cost);
      };
      walk(0, [], 0);
      const ours = value(cands, selectWithinBudget(cands, budget));
      expect(ours).toBeGreaterThanOrEqual(0.95 * opt);
    }
  });

  it('prefers a signature everywhere to one body when the budget is tight', () => {
    const sel = selectWithinBudget(cands, 45);
    expect(sel.every((s) => s.level.name === 'signature')).toBe(true);
    expect(sel.length).toBe(4);
  });

  it('puts the most relevant first and the second most relevant last', () => {
    const sel = selectWithinBudget(cands, 1000);
    expect(sel[0].id).toBe('a');
    expect(sel[sel.length - 1].id).toBe('b');
  });
});
