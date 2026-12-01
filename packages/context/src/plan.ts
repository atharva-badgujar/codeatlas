import { isTestPath, type GraphNode } from '@codeatlas/core';
import { changesWith } from './history';
import { answer, fileOf, Meter, resolve, RUN_EDGES, type Answer, type Ctx } from './symbols';
import { testsForNodes } from './tests';

export interface Plan {
  goal: string;
  files: string[];
  symbols: string[];
}

/** What a plan is expected to touch: the planned code, what calls it and what it calls, files that change with it, and its tests. */
export function planFootprint(ctx: Ctx, plan: Plan): { planned: Set<string>; expected: Map<string, string>; unknown: string[] } {
  const planned = new Set<string>();
  const expected = new Map<string, string>(); // file -> why
  const unknown: string[] = [];
  const nodes: GraphNode[] = [];
  for (const f of plan.files) {
    const file = f.replace(/^\.\//, '');
    if (ctx.index.byId.has(`file:${file}`)) {
      planned.add(file);
      nodes.push(...ctx.index.graph.nodes.filter((n) => n.loc?.file === file && n.kind === 'function'));
    } else planned.add(file); // a new file is a legitimate plan
  }
  for (const s of plan.symbols) {
    const m = resolve(ctx, s);
    if (m.length === 0) { unknown.push(s); continue; }
    for (const n of m.slice(0, 3)) {
      nodes.push(n);
      if (n.loc) planned.add(n.loc.file);
    }
  }
  const add = (file: string | undefined, why: string): void => {
    if (file && !planned.has(file) && !expected.has(file)) expected.set(file, why);
  };
  for (const n of nodes) {
    for (const r of ctx.index.reach(n.id, { direction: 'callers', kinds: RUN_EDGES, hops: 2, passThrough: ['route'], cap: 400 }).reached) add(fileOf(r.node), `calls ${n.name}`);
    for (const r of ctx.index.reach(n.id, { direction: 'callees', kinds: RUN_EDGES, hops: 1, cap: 200 }).reached) add(fileOf(r.node), `called by ${n.name}`);
  }
  for (const f of [...planned]) for (const p of changesWith(ctx, f)) add(p.file, `usually changes with ${f} [history]`);
  for (const [t] of testsForNodes(ctx, nodes)) add(t, 'test');
  return { planned, expected, unknown };
}

/** The reply to recording a plan: what it covers and what it will probably have to touch too. */
export function planReport(ctx: Ctx, plan: Plan): Answer {
  const meter = new Meter(ctx);
  const { planned, expected, unknown } = planFootprint(ctx, plan);
  const lines = [`Plan recorded: ${plan.goal}`, `Planned files (${planned.size}): ${[...planned].sort().join(', ') || 'none'}`];
  if (unknown.length) lines.push(`Not found: ${unknown.join(', ')}`);
  const rows = [...expected].sort((a, b) => Number(isTestPath(a[0])) - Number(isTestPath(b[0])) || (a[0] < b[0] ? -1 : 1));
  if (rows.length) {
    lines.push(`Likely to need a look too (${rows.length}):`);
    for (const [f, why] of rows.slice(0, 15)) { meter.touch(f); lines.push(`  ${f}  (${why})`); }
    if (rows.length > 15) lines.push(`  … ${rows.length - 15} more`);
  }
  lines.push('codeatlas_verify will flag edits outside the plan and this footprint.');
  return answer(lines.join('\n'), meter);
}

/** Edits outside a plan's footprint, and planned files left untouched. */
export function scopeCheck(ctx: Ctx, plan: Plan, touched: string[]): { unexpected: string[]; untouched: string[] } {
  const { planned, expected } = planFootprint(ctx, plan);
  const t = new Set(touched);
  return {
    unexpected: touched.filter((f) => !planned.has(f) && !expected.has(f)).sort(),
    untouched: [...planned].filter((f) => !t.has(f)).sort(),
  };
}
