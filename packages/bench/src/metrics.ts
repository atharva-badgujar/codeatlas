/**
 * Retrieval metrics over a ranked list of items, each with a token cost. `gold` is the set of items a correct answer
 * needs. Pure functions, so every number in a benchmark report can be checked by hand.
 */

export interface Item {
  id: string;
  /** Estimated tokens to show this item to the agent. */
  cost: number;
  /** The item that brings this one along (a function comes with the file that is read whole); it is seen only if that one is. */
  within?: string;
}

/** Share of `gold` that fits when items are taken in rank order until `budget` tokens are spent. An item that would overflow is skipped, as a context packer would. */
export function recallAtBudget(ranked: Item[], gold: Set<string>, budget: number): number {
  if (gold.size === 0) return 0;
  let spent = 0;
  let hit = 0;
  const taken = new Set<string>();
  for (const it of ranked) {
    if (it.within ? !taken.has(it.within) : spent + it.cost > budget) continue;
    spent += it.cost;
    taken.add(it.id);
    if (gold.has(it.id)) hit += 1;
  }
  return hit / gold.size;
}

/** Tokens spent, in rank order, until at least `target` of `gold` has been seen. Infinity when the ranking never gets there. */
export function tokensToRecall(ranked: Item[], gold: Set<string>, target = 0.8): number {
  if (gold.size === 0) return Infinity;
  const need = Math.ceil(gold.size * target - 1e-9);
  let spent = 0;
  let hit = 0;
  for (const it of ranked) {
    spent += it.cost;
    if (gold.has(it.id)) hit += 1;
    if (hit >= need) return spent;
  }
  return Infinity;
}

/** 1 / rank of the first relevant item (1-based); 0 when none is ranked. */
export function reciprocalRank(ranked: Array<{ id: string }>, gold: Set<string>): number {
  const i = ranked.findIndex((r) => gold.has(r.id));
  return i < 0 ? 0 : 1 / (i + 1);
}

/** Normalised discounted cumulative gain at k, binary relevance. */
export function ndcgAt(ranked: Array<{ id: string }>, gold: Set<string>, k = 10): number {
  let dcg = 0;
  ranked.slice(0, k).forEach((r, i) => {
    if (gold.has(r.id)) dcg += 1 / Math.log2(i + 2);
  });
  let ideal = 0;
  for (let i = 0; i < Math.min(k, gold.size); i += 1) ideal += 1 / Math.log2(i + 2);
  return ideal === 0 ? 0 : dcg / ideal;
}

/** Precision and recall of a predicted set against the true one. */
export function precisionRecall(predicted: Set<string>, truth: Set<string>): { precision: number; recall: number } {
  let both = 0;
  for (const p of predicted) if (truth.has(p)) both += 1;
  return { precision: predicted.size ? both / predicted.size : 0, recall: truth.size ? both / truth.size : 0 };
}

export const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Median that ignores Infinity values unless all are infinite. */
export function median(xs: number[]): number {
  const finite = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (finite.length === 0) return Infinity;
  const m = Math.floor(finite.length / 2);
  return finite.length % 2 ? finite[m] : (finite[m - 1] + finite[m]) / 2;
}
