import { isTestPath, type GraphNode } from '@codeatlas/core';
import { answer, fileOf, isCode, Meter, type Answer, type Ctx } from './symbols';
import { fileCoverage } from './observed';

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** Files that usually change with this one, from history, strongest first. Only couplings above chance (lift > 1) or very frequent ones. */
export function changesWith(ctx: Ctx, file: string, limit = 5): Array<{ file: string; confidence: number; commits: number; lift: number }> {
  return (ctx.history?.coChange[file] ?? []).filter((x) => x.commits >= 2 && (x.lift > 1 || x.confidence >= 0.5)).slice(0, limit);
}

/** Co-change as extra graph edges (file to file), weighted by confidence: links the static scan cannot see, such as dynamic calls or config. */
export function historyEdges(ctx: Ctx, minConfidence = 0.3): Array<{ from: string; to: string; weight: number }> {
  const out: Array<{ from: string; to: string; weight: number }> = [];
  if (!ctx.history) return out;
  const files = new Set(ctx.index.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name));
  for (const [a, list] of Object.entries(ctx.history.coChange)) {
    if (!files.has(a)) continue;
    for (const x of list) if (x.confidence >= minConfidence && files.has(x.file) && a < x.file) out.push({ from: `file:${a}`, to: `file:${x.file}`, weight: 0.5 * x.confidence });
  }
  return out;
}

/** Fix commits that touched the lines of this code now (via blame), newest first. Needs `ctx.blame`; falls back to fixes in the file. */
export function earlierFixes(ctx: Ctx, n: GraphNode): { scope: 'code' | 'file'; fixes: Array<{ sha: string; subject: string }> } {
  const file = fileOf(n);
  const inFile = file ? ctx.history?.fixes[file] ?? [] : [];
  if (inFile.length === 0) return { scope: 'file', fixes: [] };
  if (ctx.blame && n.loc && n.kind !== 'file') {
    const shas = ctx.blame(n.loc.file, n.loc.startLine, n.loc.endLine);
    return { scope: 'code', fixes: inFile.filter((f) => shas.has(f.sha)).map(({ sha, subject }) => ({ sha, subject })) };
  }
  return { scope: 'file', fixes: inFile.map(({ sha, subject }) => ({ sha, subject })) };
}

/** History lines for a piece of code, for impact and read_symbol: what changes with its file, and earlier fixes in it. */
export function historyNotes(ctx: Ctx, n: GraphNode, meter?: Meter): string[] {
  if (!ctx.history) return [];
  const out: string[] = [];
  const file = fileOf(n);
  const partners = file ? changesWith(ctx, file) : [];
  if (partners.length) {
    out.push('Usually changes with [history]:');
    for (const p of partners) {
      meter?.touch(p.file);
      out.push(`  ${p.file}  (${pct(p.confidence)} of ${p.commits} commits${p.lift > 1.5 ? `, ${p.lift.toFixed(1)}× chance` : ''})`);
    }
  }
  const { scope, fixes } = earlierFixes(ctx, n);
  if (fixes.length) out.push(`Earlier fixes in this ${scope} [history]: ${fixes.slice(0, 3).map((f) => `${f.sha.slice(0, 8)} "${f.subject.slice(0, 60)}"`).join('; ')}${fixes.length > 3 ? ` +${fixes.length - 3}` : ''}`);
  return out;
}

/**
 * Hotspots (Tornhill): code that is both complicated and often changed is where defects concentrate. Risk is the product
 * of a file's recent churn and the total complexity of its functions, each as a percentile, so neither dominates.
 */
export function riskReport(ctx: Ctx, limit = 15): Answer {
  const meter = new Meter(ctx);
  const complexity = new Map<string, { total: number; worst?: GraphNode }>();
  for (const n of ctx.index.graph.nodes) {
    if (!isCode(n) || n.kind === 'route' || isTestPath(n.loc!.file)) continue;
    const c = typeof n.meta?.complexity === 'number' ? n.meta.complexity : 1;
    const x = complexity.get(n.loc!.file) ?? { total: 0 };
    x.total += c;
    if (!x.worst || c > (x.worst.meta?.complexity as number ?? 1)) x.worst = n;
    complexity.set(n.loc!.file, x);
  }
  const files = [...complexity.keys()].sort();
  if (files.length === 0) return answer('No functions found.', meter);
  const churn = (f: string): number => ctx.history?.churn[f] ?? 0;
  const pctl = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return (v: number): number => (sorted.length <= 1 ? 1 : sorted.filter((x) => x <= v).length / sorted.length);
  };
  const cp = pctl(files.map((f) => complexity.get(f)!.total));
  const hp = pctl(files.map(churn));
  // With fresh coverage, code no test runs counts more: risk × (1 - share of lines that ran) [observed].
  const untested = (f: string): number => { const c = fileCoverage(ctx, f); return c === undefined ? 1 : 0.25 + 0.75 * (1 - c); };
  const rows = files
    .map((f) => ({ f, risk: (ctx.history ? cp(complexity.get(f)!.total) * hp(churn(f)) : cp(complexity.get(f)!.total)) * untested(f), c: complexity.get(f)! }))
    .sort((a, b) => b.risk - a.risk || (a.f < b.f ? -1 : 1));
  const lines = [ctx.history
    ? `Hotspots: complicated code that changes often (complexity percentile × churn percentile over ${ctx.history.commits} commits) [history]:`
    : 'Most complicated files (no git history available, so complexity only):'];
  for (const r of rows.slice(0, limit)) {
    meter.touch(r.f);
    const worst = r.c.worst;
    const fixes = ctx.history?.fixes[r.f]?.length ?? 0;
    const cov = fileCoverage(ctx, r.f);
    lines.push(`  ${r.f}  risk ${r.risk.toFixed(2)}  complexity ${r.c.total}${ctx.history ? `, churn ${Math.round(churn(r.f))}` : ''}${fixes ? `, ${fixes} fixes` : ''}${cov !== undefined ? `, ${Math.round(cov * 100)}% ran [observed]` : ''}${worst ? `  worst: ${worst.name} (${worst.meta?.complexity ?? '?'}) L${worst.loc!.startLine}` : ''}`);
  }
  return answer(lines.join('\n'), meter);
}
