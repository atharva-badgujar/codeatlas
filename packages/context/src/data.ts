import type { GraphNode } from '@codeatlas/core';
import { answer, fileOf, Meter, RUN_EDGES, where, type Answer, type Ctx } from './symbols';

const OP_ORDER = { read: 0, write: 1, delete: 2 } as const;
type Op = keyof typeof OP_ORDER;

const entityLabel = (n: GraphNode): string => `${n.name} (${String(n.meta?.store ?? 'data')})`;

/** Tables a piece of code touches itself: [entity, ops, uncertain]. */
export function dataOf(ctx: Ctx, id: string): Array<{ entity: GraphNode; ops: Op[]; uncertain: boolean }> {
  const by = new Map<string, { entity: GraphNode; ops: Set<Op>; uncertain: boolean }>();
  for (const e of ctx.index.out.get(id) ?? []) {
    if (e.kind !== 'data') continue;
    const entity = ctx.index.byId.get(e.to);
    if (!entity) continue;
    const x = by.get(e.to) ?? { entity, ops: new Set<Op>(), uncertain: false };
    x.ops.add((e.label as Op) ?? 'read');
    x.uncertain ||= e.confidence === 'heuristic';
    by.set(e.to, x);
  }
  return [...by.values()].map((x) => ({ entity: x.entity, ops: [...x.ops].sort((a, b) => OP_ORDER[a] - OP_ORDER[b]), uncertain: x.uncertain })).sort((a, b) => (a.entity.id < b.entity.id ? -1 : 1));
}

/** Tables reached by a function and everything it calls (a few steps down): what running it does to data. */
export function dataReached(ctx: Ctx, id: string, hops = 3): Array<{ entity: GraphNode; ops: Op[]; via: string[] }> {
  const by = new Map<string, { entity: GraphNode; ops: Set<Op>; via: Set<string> }>();
  const visit = (nodeId: string, name: string): void => {
    for (const d of dataOf(ctx, nodeId)) {
      const x = by.get(d.entity.id) ?? { entity: d.entity, ops: new Set<Op>(), via: new Set<string>() };
      for (const o of d.ops) x.ops.add(o);
      x.via.add(name);
      by.set(d.entity.id, x);
    }
  };
  const start = ctx.index.byId.get(id);
  if (start) visit(id, start.name);
  for (const r of ctx.index.reach(id, { direction: 'callees', kinds: RUN_EDGES, hops, passThrough: ['route'], skip: (n) => n.kind === 'unknown', cap: 2000 }).reached) visit(r.node.id, r.node.name);
  return [...by.values()].map((x) => ({ entity: x.entity, ops: [...x.ops].sort((a, b) => OP_ORDER[a] - OP_ORDER[b]), via: [...x.via].sort() })).sort((a, b) => (a.entity.id < b.entity.id ? -1 : 1));
}

/** One line for read_symbol and impact: "data: reads users, orders · writes audit_log". */
export function dataLine(ctx: Ctx, id: string, reached = false): string | undefined {
  const rows = reached ? dataReached(ctx, id) : dataOf(ctx, id);
  if (rows.length === 0) return undefined;
  const byOp: Record<Op, string[]> = { read: [], write: [], delete: [] };
  for (const r of rows) for (const o of r.ops) byOp[o].push(entityLabel(r.entity));
  const words = { read: 'reads', write: 'writes', delete: 'deletes' } as const;
  return `${reached ? 'Data it reaches' : 'Data'}: ${(['read', 'write', 'delete'] as const).filter((o) => byOp[o].length).map((o) => `${words[o]} ${byOp[o].join(', ')}`).join(' · ')}`;
}

/**
 * Which code reads, writes and deletes each table or collection. Without a name: every entity with its readers and
 * writers counted. With one: each function that touches it, how, and the routes that lead to it.
 */
export function dataReport(ctx: Ctx, query?: string): Answer {
  const meter = new Meter(ctx);
  const entities = ctx.index.graph.nodes.filter((n) => n.kind === 'entity').sort((a, b) => (a.id < b.id ? -1 : 1));
  if (entities.length === 0) return answer('No data access found. Recognised: Prisma, Mongoose, Sequelize, TypeORM, Knex, SQL strings (TS/JS); Django, SQLAlchemy, PyMongo, SQL strings (Python).', meter);
  const touching = (e: GraphNode) => (ctx.index.inn.get(e.id) ?? []).filter((x) => x.kind === 'data');
  const q = query?.trim().toLowerCase();
  const hits = q ? entities.filter((e) => e.name.toLowerCase() === q || e.id.toLowerCase() === q || e.name.toLowerCase().includes(q)) : entities;
  if (hits.length === 0) return answer(`No table or collection matches "${query}". ${entities.length} exist; ask without a name to list them.`, meter);

  if (!q || hits.length > 1) {
    const lines = [`${hits.length} tables and collections (readers / writers / deleters):`];
    for (const e of hits.slice(0, 60)) {
      const edges = touching(e);
      const count = (op: Op) => new Set(edges.filter((x) => (x.label ?? 'read') === op).map((x) => x.from)).size;
      const unsure = edges.some((x) => x.confidence === 'heuristic');
      lines.push(`  ${entityLabel(e)}  ${count('read')} / ${count('write')} / ${count('delete')}${unsure ? '  [name partly built at run time]' : ''}`);
    }
    if (hits.length > 60) lines.push(`  … ${hits.length - 60} more`);
    return answer(lines.join('\n'), meter);
  }

  const e = hits[0];
  const lines = [`${entityLabel(e)}`];
  const rows = new Map<string, { node: GraphNode; ops: Set<string>; at: string; unsure: boolean }>();
  for (const x of touching(e)) {
    const n = ctx.index.byId.get(x.from);
    if (!n) continue;
    const r = rows.get(n.id) ?? { node: n, ops: new Set<string>(), at: x.evidence ? `${x.evidence.file}:${x.evidence.startLine}` : where(n), unsure: false };
    r.ops.add(x.label ?? 'read');
    r.unsure ||= x.confidence === 'heuristic';
    rows.set(n.id, r);
  }
  for (const op of ['write', 'delete', 'read'] as const) {
    const list = [...rows.values()].filter((r) => r.ops.has(op));
    if (!list.length) continue;
    lines.push(`${op === 'read' ? 'Read' : op === 'write' ? 'Written' : 'Deleted'} by (${list.length}):`);
    for (const r of list.slice(0, 15)) {
      meter.touch(fileOf(r.node));
      lines.push(`  ${r.node.kind === 'file' ? 'module' : r.node.name}  ${r.at}${r.unsure ? '  [uncertain]' : ''}`);
    }
  }
  // Which routes end up here: walk callers from every function that touches the table.
  const routes = new Set<string>();
  for (const r of rows.values()) {
    for (const up of ctx.index.reach(r.node.id, { direction: 'callers', kinds: RUN_EDGES, hops: 4, cap: 500 }).reached) if (up.node.kind === 'route') routes.add(up.node.name);
  }
  if (routes.size) lines.push(`Reached from routes: ${[...routes].sort().slice(0, 12).join(', ')}${routes.size > 12 ? ` +${routes.size - 12}` : ''}`);
  return answer(lines.join('\n'), meter);
}
