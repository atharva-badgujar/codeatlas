import type { GraphNode } from '@codeatlas/core';
import { contentHash } from '@codeatlas/runtime';
import type { Ctx } from './symbols';

export type Observed =
  | { status: 'none' }
  | { status: 'stale' }
  | { status: 'unmeasured' }
  | { status: 'ran' | 'never-ran'; covered: number; measured: number; tests: string[] };

const fresh = new WeakMap<Ctx, Map<string, boolean>>();

/** Evidence for a file, only while the file is unchanged since the report was imported. */
export function fileEvidence(ctx: Ctx, file: string): { status: 'none' | 'stale' } | { status: 'ok'; covered: Set<number>; uncovered: Set<number>; tests?: Record<string, number[]> } {
  const e = ctx.evidence?.files[file];
  if (!e) return { status: 'none' };
  let memo = fresh.get(ctx);
  if (!memo) fresh.set(ctx, (memo = new Map()));
  if (!memo.has(file)) memo.set(file, contentHash(ctx.source.text(file) ?? '') === e.hash);
  if (!memo.get(file)) return { status: 'stale' };
  return { status: 'ok', covered: new Set(e.covered), uncovered: new Set(e.uncovered), ...(e.tests ? { tests: e.tests } : {}) };
}

/** Whether a function's lines ran when the coverage was taken, and which tests ran them when the report says. */
export function observed(ctx: Ctx, n: GraphNode): Observed {
  if (!n.loc) return { status: 'none' };
  const f = fileEvidence(ctx, n.loc.file);
  if (f.status !== 'ok') return f.status === 'stale' ? { status: 'stale' } : { status: 'none' };
  let covered = 0;
  let measured = 0;
  for (let l = n.loc.startLine; l <= n.loc.endLine; l += 1) {
    if (f.covered.has(l)) { covered += 1; measured += 1; } else if (f.uncovered.has(l)) measured += 1;
  }
  if (measured === 0) return { status: 'unmeasured' };
  const tests = Object.entries(f.tests ?? {})
    .filter(([, lines]) => lines.some((l) => l >= n.loc!.startLine && l <= n.loc!.endLine))
    .map(([t]) => t)
    .sort();
  return { status: covered > 0 ? 'ran' : 'never-ran', covered, measured, tests };
}

/** One line for read_symbol and friends, tagged [observed] so it is never mistaken for static inference. */
export function observedLine(ctx: Ctx, n: GraphNode): string | undefined {
  if (!ctx.evidence) return undefined;
  const o = observed(ctx, n);
  const when = ctx.evidence.commit ? ` at ${ctx.evidence.commit.slice(0, 8)}` : '';
  if (o.status === 'stale') return `Runtime [observed]: the file changed since the coverage was imported${when}; re-import it to know what runs.`;
  if (o.status === 'ran') return `Runtime [observed]: ran, ${o.covered} of ${o.measured} measured lines${o.tests.length ? `, by ${o.tests.slice(0, 3).join(', ')}${o.tests.length > 3 ? ` +${o.tests.length - 3}` : ''}` : ''}${when}.`;
  if (o.status === 'never-ran') return `Runtime [observed]: never ran in the imported coverage${when} (${o.measured} measured lines). No test exercises it.`;
  return undefined;
}

/** Share of measured lines that ran in a file, when its evidence is fresh. */
export function fileCoverage(ctx: Ctx, file: string): number | undefined {
  const f = fileEvidence(ctx, file);
  if (f.status !== 'ok') return undefined;
  const total = f.covered.size + f.uncovered.size;
  return total ? f.covered.size / total : undefined;
}
