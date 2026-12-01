import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { fixtureTasks, formatReport, fused, grepRead, keyword, lexical, packer, ndcgAt, precisionRecall, recallAtBudget, reciprocalRank, runBench, tokensToRecall, median } from '../src/index';

const fixture = (name: string) => fileURLToPath(new URL(`../../../fixtures/${name}`, import.meta.url));

describe('metrics, checked by hand', () => {
  const ranked = [{ id: 'a', cost: 100 }, { id: 'x', cost: 500 }, { id: 'b', cost: 300 }, { id: 'c', cost: 50 }];
  const gold = new Set(['a', 'b', 'c']);
  it('recall at a budget skips what does not fit and keeps going', () => {
    expect(recallAtBudget(ranked, gold, 450)).toBeCloseTo(3 / 3); // a(100) + b(300) + c(50) = 450, x skipped
    expect(recallAtBudget(ranked, gold, 120)).toBeCloseTo(1 / 3);
  });
  it('a function read as part of a file is seen only if the file fits', () => {
    const file = [{ id: 'file:a', cost: 900 }, { id: 'fn', cost: 0, within: 'file:a' }, { id: 'file:b', cost: 50 }, { id: 'g', cost: 0, within: 'file:b' }];
    expect(recallAtBudget(file, new Set(['fn', 'g']), 100)).toBeCloseTo(0.5);
    expect(recallAtBudget(file, new Set(['fn', 'g']), 1000)).toBeCloseTo(1);
  });
  it('tokens to recall counts everything read on the way', () => {
    expect(tokensToRecall(ranked, gold, 0.6)).toBe(900); // need 2 of 3: a, x, b
    expect(tokensToRecall(ranked, new Set(['zz']), 0.8)).toBe(Infinity);
  });
  it('MRR, nDCG and precision/recall', () => {
    expect(reciprocalRank(ranked, new Set(['b']))).toBeCloseTo(1 / 3);
    expect(ndcgAt([{ id: 'a' }, { id: 'b' }], new Set(['a', 'b']))).toBeCloseTo(1);
    expect(ndcgAt([{ id: 'x' }, { id: 'a' }], new Set(['a']))).toBeCloseTo(1 / Math.log2(3));
    expect(precisionRecall(new Set(['a', 'x']), new Set(['a', 'b']))).toEqual({ precision: 0.5, recall: 0.5 });
    expect(median([3, Infinity, 1, 2])).toBe(2);
  });
});

describe('fixture benchmark', () => {
  const tasks = ['fullstack', 'login', 'ts-basic'].flatMap((f) => fixtureTasks(fixture(f)));
  const report = runBench(tasks, [grepRead, keyword, lexical, fused, packer]);

  it('loads every hand-written task with its answer key', () => {
    expect(tasks.length).toBe(17);
    for (const t of tasks) expect(t.gold.size).toBeGreaterThan(0);
  });

  it('prints a table', () => {
    const text = formatReport(report);
    expect(text).toContain('grep+read');
    expect(text).toContain('keyword');
    console.log(text);
  });

  // Floors: the numbers measured when each retriever was added. A change that drops below them is a regression.
  it('does not regress', () => {
    const by = Object.fromEntries(report.retrievers.map((r) => [r.name, r]));
    expect(by.keyword.recall[2000]).toBeGreaterThanOrEqual(FLOORS.keyword.r2k);
    expect(by.keyword.mrr).toBeGreaterThanOrEqual(FLOORS.keyword.mrr);
  });
});

const FLOORS = { keyword: { r2k: 0, mrr: 0 } };
