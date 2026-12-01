import { estimateTokens } from './tokens';

/** One way to show a candidate: its rendered text, what it costs, and how much of the candidate it conveys (0..1). */
export interface Level {
  name: string;
  text: string;
  cost: number;
  gain: number;
}

export interface Candidate {
  id: string;
  /** How relevant the candidate is (any positive scale). */
  relevance: number;
  /** Ways to show it, cheapest first. Showing nothing is implicit. */
  levels: Level[];
  /** Other candidates this one partly shows (e.g. the functions its body calls), with how much (0..1). */
  covers?: Map<string, number>;
}

export interface Selection {
  id: string;
  level: Level;
}

export const level = (name: string, text: string, gain: number): Level => ({ name, text, cost: estimateTokens(text) + 1, gain });

/**
 * Chooses what to show within `budget` tokens: a multiple-choice knapsack whose objective is facility-location
 * coverage, F(S) = Σ_j relevance_j · max_{i∈S} cover(i, j) · gain(level_i), which is monotone submodular. Greedy by
 * marginal gain per token (each step may add a candidate or upgrade one already chosen), then compared with the best
 * single item that fits, which bounds the result at (1 - 1/e)/2 of the optimum (Khuller, Moss & Naor; Krause & Golovin).
 * Starting the greedy from every single item and from pairs of the leading items (partial enumeration) narrows the gap further.
 */
export function selectWithinBudget(candidates: Candidate[], budget: number): Selection[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const coverOf = (from: Candidate, to: string): number => (from.id === to ? 1 : from.covers?.get(to) ?? 0);
  // Built once: what each candidate covers and by how much, as parallel arrays for the hot loop below.
  const targetIds = new Map(candidates.map((c) => [c.id, [c.id, ...(c.covers?.keys() ?? [])].filter((j) => byId.has(j))]));
  const targetCover = new Map(candidates.map((c) => [c.id, targetIds.get(c.id)!.map((j) => coverOf(c, j))]));
  const targetsOf = (c: Candidate): string[] => targetIds.get(c.id)!;

  const value = (sel: Map<string, Level>): number => {
    const cov = new Map<string, number>();
    for (const [id, lv] of sel) {
      const c = byId.get(id)!;
      for (const j of targetsOf(c)) cov.set(j, Math.max(cov.get(j) ?? 0, coverOf(c, j) * lv.gain));
    }
    let v = 0;
    for (const [j, x] of cov) v += (byId.get(j)?.relevance ?? 0) * x;
    return v;
  };

  /** Cost-benefit greedy from a starting selection: each step adds a candidate or upgrades one to a richer level. */
  const greedy = (start: Map<string, Level>): Map<string, Level> => {
    const chosen = new Map(start);
    const best = new Map<string, number>(); // best[j] = max cover × gain so far; the objective is Σ relevance_j · best[j]
    let spent = 0;
    for (const [id, lv] of chosen) {
      spent += lv.cost;
      const c = byId.get(id)!;
      for (const j of targetsOf(c)) best.set(j, Math.max(best.get(j) ?? 0, coverOf(c, j) * lv.gain));
    }
    for (;;) {
      let pick: { c: Candidate; lv: Level; ratio: number } | undefined;
      for (const c of candidates) {
        const current = chosen.get(c.id);
        for (const lv of c.levels) {
          if (current && lv.gain <= current.gain) continue;
          const extra = lv.cost - (current?.cost ?? 0);
          if (extra <= 0 || spent + extra > budget) continue;
          let delta = 0;
          const ids = targetsOf(c);
          const covs = targetCover.get(c.id)!;
          for (let k = 0; k < ids.length; k += 1) {
            const would = covs[k] * lv.gain;
            const now = best.get(ids[k]) ?? 0;
            if (would > now) delta += byId.get(ids[k])!.relevance * (would - now);
          }
          const ratio = delta / extra;
          if (ratio > 0 && (!pick || ratio > pick.ratio || (ratio === pick.ratio && c.id < pick.c.id))) pick = { c, lv, ratio };
        }
      }
      if (!pick) return chosen;
      spent += pick.lv.cost - (chosen.get(pick.c.id)?.cost ?? 0);
      chosen.set(pick.c.id, pick.lv);
      for (const j of targetsOf(pick.c)) best.set(j, Math.max(best.get(j) ?? 0, coverOf(pick.c, j) * pick.lv.gain));
    }
  };

  // Partial enumeration (Sviridenko): start the greedy from nothing, from every single item that fits, and from every
  // pair among the most relevant candidates; keep the best. Singles include the "best single item" safeguard behind the
  // (1 - 1/e)/2 bound; pairs repair the classic knapsack failure where cheap early picks crowd out a valuable large item.
  let result = greedy(new Map());
  let bestValue = value(result);
  const tryStart = (start: Map<string, Level>): void => {
    let cost = 0;
    for (const lv of start.values()) cost += lv.cost;
    if (cost > budget) return;
    const r = greedy(start);
    const v = value(r);
    if (v > bestValue + 1e-12) { result = r; bestValue = v; }
  };
  for (const c of candidates) for (const lv of c.levels) tryStart(new Map([[c.id, lv]]));
  const lead = [...candidates].sort((x, y) => y.relevance - x.relevance || (x.id < y.id ? -1 : 1)).slice(0, 6);
  for (let i = 0; i < lead.length; i += 1) for (let j = i + 1; j < lead.length; j += 1) {
    for (const a of lead[i].levels) for (const b of lead[j].levels) tryStart(new Map([[lead[i].id, a], [lead[j].id, b]]));
  }

  // Most relevant first and second-most last: models use the edges of a long context best ("lost in the middle").
  const order = [...result].sort((a, b) => byId.get(b[0])!.relevance - byId.get(a[0])!.relevance || (a[0] < b[0] ? -1 : 1));
  if (order.length > 2) order.push(order.splice(1, 1)[0]);
  return order.map(([id, lv]) => ({ id, level: lv }));
}
