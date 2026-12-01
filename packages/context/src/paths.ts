import { isTestPath, type GraphNode } from '@codeatlas/core';
import { answer, callersOf, choices, fileOf, Meter, resolve, RUN_EDGES, where, type Answer, type Ctx } from './symbols';
import { historyNotes } from './history';
import { dataLine } from './data';

const pick = (ctx: Ctx, query: string): { node?: GraphNode; error?: string } => {
  const m = resolve(ctx, query);
  if (m.length === 0) return { error: `Nothing named "${query}".` };
  if (m.length > 1) return { error: choices(ctx, query, m) };
  return { node: m[0] };
};

/**
 * How `from` reaches `to` through calls, as the shortest chain with a location at each step. It answers "does this ever
 * run that, and through what" without reading any of the code in between.
 */
export function tracePath(ctx: Ctx, from: string, to: string, maxHops = 10): Answer {
  const meter = new Meter(ctx);
  const a = pick(ctx, from);
  if (a.error) return answer(a.error, meter);
  const b = pick(ctx, to);
  if (b.error) return answer(b.error, meter);
  const start = a.node!;
  const goal = b.node!;
  const walk = ctx.index.reach(start.id, { direction: 'callees', kinds: RUN_EDGES, hops: maxHops, passThrough: ['route'], skip: (n) => n.kind === 'unknown', cap: 20_000 });
  const parent = new Map<string, string>();
  for (const r of walk.reached) parent.set(r.node.id, r.edge.from);
  if (!parent.has(goal.id)) {
    const back = ctx.index.reach(goal.id, { direction: 'callees', kinds: RUN_EDGES, hops: maxHops, passThrough: ['route'], cap: 20_000 });
    const reverse = back.reached.some((r) => r.node.id === start.id);
    return answer(
      `No call path from ${start.name} to ${goal.name} within ${maxHops} steps.${reverse ? ` The other way round exists: ${goal.name} reaches ${start.name}.` : ''} Dynamic calls, callbacks and calls from outside the project are not seen.`,
      meter,
    );
  }
  const chain: GraphNode[] = [];
  for (let id: string | undefined = goal.id; id; id = parent.get(id)) {
    const n = ctx.index.byId.get(id);
    if (n) chain.unshift(n);
    if (id === start.id) break;
  }
  const lines = [`${chain.length - 1} step${chain.length === 2 ? '' : 's'}:`];
  chain.forEach((n, i) => {
    meter.touch(fileOf(n));
    lines.push(`${i === 0 ? '  ' : '→ '}${n.name}  ${where(n)}`);
  });
  const uncertain = walk.reached.some((r) => chain.some((c) => c.id === r.node.id) && r.edge.confidence === 'heuristic');
  if (uncertain) lines.push('Some links on this path are heuristic (matched by name): verify them.');
  return answer(lines.join('\n'), meter);
}

/**
 * What a change to one function can reach: the direct callers, then everything above them, grouped by file, with the
 * routes it ends up behind and the test files among them. A zero says it is safe to remove, as far as the scan can see.
 */
export function impact(ctx: Ctx, target: string, hops = 3): Answer {
  const meter = new Meter(ctx);
  const t = pick(ctx, target);
  if (t.error) return answer(t.error, meter);
  const n = t.node!;
  meter.touch(n.loc?.file);
  const up = ctx.index.reach(n.id, { direction: 'callers', kinds: RUN_EDGES, hops, passThrough: ['route'], skip: (x) => x.kind === 'unknown', cap: 2000 });
  const direct = callersOf(ctx, n.id);
  const lines = [`Changing ${n.name}  ${where(n)}`];
  if (up.reached.length === 0) {
    lines.push('No calls to it were found. Calls like obj.fn(), callbacks and dynamic calls are often not resolved, so search the text for its name before deleting it.');
    lines.push(...historyNotes(ctx, n, meter));
    return answer(lines.join('\n'), meter);
  }
  lines.push(`Direct callers (${direct.length}):`);
  for (const { node, edge } of direct.slice(0, 10)) {
    const at = edge.evidence ?? node.loc;
    meter.touch(at?.file);
    lines.push(`  ${node.kind === 'file' ? 'module' : node.name}  ${at ? `${at.file}:${at.startLine}` : ''}`);
  }
  if (direct.length > 10) lines.push(`  … ${direct.length - 10} more`);

  const code = up.reached.filter((r) => r.node.kind !== 'route');
  const byFile = new Map<string, number>();
  for (const r of code) {
    const f = fileOf(r.node);
    if (f) byFile.set(f, (byFile.get(f) ?? 0) + 1);
  }
  const files = [...byFile].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  lines.push(`Reaches ${code.length} function${code.length === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'} within ${hops} steps${up.truncated ? ` (cut off, ${up.truncated} more)` : ''}:`);
  for (const [f, c] of files.slice(0, 10)) {
    meter.touch(f);
    lines.push(`  ${f}  (${c})`);
  }
  if (files.length > 10) lines.push(`  … ${files.length - 10} more files`);
  const routes = up.reached.filter((r) => r.node.kind === 'route' || r.node.kind === 'endpoint').map((r) => r.node.name);
  if (routes.length) lines.push(`Behind routes and client calls: ${[...new Set(routes)].sort().slice(0, 10).join(', ')}`);
  const tests = files.map(([f]) => f).filter(isTestPath);
  lines.push(tests.length ? `Tests that reach it: ${tests.slice(0, 6).join(', ')}` : 'No test file reaches it through calls the scan can see.');
  const data = dataLine(ctx, n.id, true);
  if (data) lines.push(data);
  lines.push(...historyNotes(ctx, n, meter));
  return answer(lines.join('\n'), meter);
}
