import { isTestPath } from '@codeatlas/core';
import { changesWith, RUN_EDGES, testsForNodes } from '@codeatlas/context';
import { mean, median, ndcgAt, precisionRecall, recallAtBudget, reciprocalRank, tokensToRecall } from './metrics';
import type { Retriever } from './retrievers';
import type { Task } from './tasks';

export const BUDGETS = [1000, 2000, 4000, 8000] as const;

export interface RetrieverScore {
  name: string;
  recall: Record<(typeof BUDGETS)[number], number>;
  mrr: number;
  ndcg10: number;
  /** Median tokens before 80% of the answer has been seen (Infinity when most tasks never get there). */
  tokensTo80: number;
  /** Share of tasks where 80% of the answer is reachable at all. */
  reach80: number;
}

export interface Report {
  tasks: number;
  retrievers: RetrieverScore[];
  /** Static impact from one changed function, judged against the other functions the same change touched. */
  impact: { tasks: number; precision: number; recall: number };
  /** Tests found for the changed code, judged against the test files the change touched. */
  tests: { tasks: number; recall: number };
  /** Other files the change touched, predicted from one changed function: by static links alone, and adding co-change from history. */
  files: { tasks: number; static: { precision: number; recall: number }; withHistory: { precision: number; recall: number } };
}

/** Scores every retriever on every task, plus the impact and test analyses that do not depend on ranking. */
export function runBench(tasks: Task[], retrievers: Retriever[]): Report {
  const scores = retrievers.map((r): RetrieverScore => {
    const per = tasks.map((t) => {
      const ranked = r.rank(t.ctx, t.task);
      // Rank metrics are about which code comes first; a whole-file entry only carries the cost of reading it.
      const symbols = ranked.filter((it) => !it.id.startsWith('file:'));
      return {
        recall: BUDGETS.map((b) => (r.atBudget ? recallAtBudget(r.atBudget(t.ctx, t.task, b), t.gold, Infinity) : recallAtBudget(ranked, t.gold, b))),
        mrr: reciprocalRank(symbols, t.gold),
        ndcg: ndcgAt(symbols, t.gold, 10),
        t80: tokensToRecall(ranked, t.gold, 0.8),
      };
    });
    return {
      name: r.name,
      recall: Object.fromEntries(BUDGETS.map((b, i) => [b, mean(per.map((p) => p.recall[i]))])) as RetrieverScore['recall'],
      mrr: mean(per.map((p) => p.mrr)),
      ndcg10: mean(per.map((p) => p.ndcg)),
      tokensTo80: median(per.map((p) => p.t80)),
      reach80: mean(per.map((p) => (Number.isFinite(p.t80) ? 1 : 0))),
    };
  });

  const impactRows = tasks.filter((t) => t.gold.size >= 2).map((t) => {
    const [seed, ...rest] = [...t.gold].sort();
    const reached = t.ctx.index.reach(seed, { direction: 'both', kinds: RUN_EDGES, hops: 3, passThrough: ['route'], cap: 5000 }).reached;
    const predicted = new Set(reached.filter((r) => r.node.kind === 'function' || r.node.kind === 'class').map((r) => r.node.id));
    return precisionRecall(predicted, new Set(rest));
  });

  const testRows = tasks.filter((t) => t.goldTests.size > 0).map((t) => {
    const starts = [...t.gold].map((id) => t.ctx.index.byId.get(id)).filter((n): n is NonNullable<typeof n> => Boolean(n));
    const found = new Set([...testsForNodes(t.ctx, starts).keys()].filter(isTestPath));
    return precisionRecall(found, t.goldTests).recall;
  });

  const fileRows = tasks.filter((t) => t.goldFiles.size >= 2).map((t) => {
    const [seed] = [...t.gold].sort();
    const seedFile = t.ctx.index.byId.get(seed)!.loc!.file;
    const truth = new Set([...t.goldFiles].filter((f) => f !== seedFile));
    const reached = t.ctx.index.reach(seed, { direction: 'both', kinds: RUN_EDGES, hops: 3, passThrough: ['route'], cap: 5000 }).reached;
    const stat = new Set(reached.map((r) => r.node.loc?.file ?? (r.node.kind === 'file' ? r.node.name : '')).filter((f) => f && f !== seedFile));
    const hist = new Set([...stat, ...changesWith(t.ctx, seedFile, 10).map((p) => p.file)]);
    return { s: precisionRecall(stat, truth), h: precisionRecall(hist, truth) };
  });

  return {
    tasks: tasks.length,
    retrievers: scores,
    impact: { tasks: impactRows.length, precision: mean(impactRows.map((r) => r.precision)), recall: mean(impactRows.map((r) => r.recall)) },
    tests: { tasks: testRows.length, recall: mean(testRows) },
    files: {
      tasks: fileRows.length,
      static: { precision: mean(fileRows.map((r) => r.s.precision)), recall: mean(fileRows.map((r) => r.s.recall)) },
      withHistory: { precision: mean(fileRows.map((r) => r.h.precision)), recall: mean(fileRows.map((r) => r.h.recall)) },
    },
  };
}

const pct = (x: number): string => `${Math.round(x * 100)}%`.padStart(5);
const tok = (x: number): string => (Number.isFinite(x) ? (x >= 1000 ? `${(x / 1000).toFixed(1)}k` : String(Math.round(x))) : '—').padStart(7);

/** The report as a plain-text table. */
export function formatReport(r: Report): string {
  const head = `${'retriever'.padEnd(12)}${BUDGETS.map((b) => `R@${b / 1000}k`.padStart(6)).join('')}${'MRR'.padStart(6)}${'nDCG'.padStart(6)}${'→80%'.padStart(8)}${'reach'.padStart(7)}`;
  const rows = r.retrievers.map((s) => `${s.name.padEnd(12)}${BUDGETS.map((b) => ` ${pct(s.recall[b])}`).join('')}${pct(s.mrr).padStart(6)}${pct(s.ndcg10).padStart(6)}${tok(s.tokensTo80).padStart(8)}${pct(s.reach80).padStart(7)}`);
  return [
    `${r.tasks} tasks. R@B = share of the answer seen within B tokens; →80% = median tokens to see 80% of it; reach = tasks where that happens at all.`,
    head,
    ...rows,
    `impact (3 hops, static): ${r.impact.tasks} tasks, precision ${pct(r.impact.precision).trim()}, recall ${pct(r.impact.recall).trim()}`,
    `tests found for the changed code: ${r.tests.tasks} tasks, recall ${pct(r.tests.recall).trim()}`,
    `other files the change touched: ${r.files.tasks} tasks; static links precision ${pct(r.files.static.precision).trim()} recall ${pct(r.files.static.recall).trim()}; + co-change history precision ${pct(r.files.withHistory.precision).trim()} recall ${pct(r.files.withHistory.recall).trim()}`,
  ].join('\n');
}
