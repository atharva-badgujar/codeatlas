import { answer, calleesOf, fileOf, Meter, signatureOf, where, type Answer, type Ctx } from './symbols';
import { dataLine } from './data';
import type { GraphNode } from '@codeatlas/core';

const routes = (ctx: Ctx): GraphNode[] => ctx.index.graph.nodes.filter((n) => n.kind === 'route' && n.loc);

const clientsOf = (ctx: Ctx, route: GraphNode): GraphNode[] =>
  (ctx.index.inn.get(route.id) ?? []).filter((e) => e.kind === 'http-calls').map((e) => ctx.index.byId.get(e.from)).filter((n): n is GraphNode => Boolean(n));

/**
 * The HTTP surface: each server route with where it is handled and how many client calls reach it. With a query that
 * matches one route (`GET /api/items`, or part of a path), the handler, middleware and every client call site.
 * Knowing both sides of an endpoint is what keeps an API change from breaking its callers.
 */
export function apiSurface(ctx: Ctx, query?: string, limit = 60): Answer {
  const meter = new Meter(ctx);
  const all = routes(ctx).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (all.length === 0) return answer('No server routes were found (Express and node:http routes are detected).', meter);
  const q = query?.trim().toLowerCase();
  const hits = q ? all.filter((r) => r.name.toLowerCase() === q || r.name.toLowerCase().includes(q) || (r.meta?.path as string | undefined)?.toLowerCase().includes(q)) : all;
  if (hits.length === 0) return answer(`No route matches "${query}". ${all.length} routes exist; call without a query to list them.`, meter);

  if (q && hits.length === 1) {
    const r = hits[0];
    meter.touch(r.loc!.file);
    const lines = [`${r.name}  ${where(r)}`];
    const handlers = (ctx.index.out.get(r.id) ?? []).filter((e) => e.kind === 'handles');
    for (const e of handlers) {
      const h = ctx.index.byId.get(e.to);
      if (!h) continue;
      meter.touch(fileOf(h));
      lines.push(`${e.label ?? 'handler'}: ${h.loc ? `${signatureOf(ctx, h)}  ${where(h)}` : h.name}`);
      for (const c of calleesOf(ctx, h.id).filter((x) => x.node.loc).slice(0, 6)) lines.push(`  calls ${c.node.name}  ${where(c.node)}`);
    }
    const data = handlers.map((e) => dataLine(ctx, e.to, true)).filter(Boolean);
    if (data.length) lines.push(...new Set(data as string[]));
    const clients = clientsOf(ctx, r);
    lines.push(clients.length ? `Client calls (${clients.length}):` : 'Client calls: none found in the project (other services or outside callers are not visible).');
    for (const c of clients.slice(0, 12)) { meter.touch(c.loc?.file); lines.push(`  ${c.name}  ${where(c)}`); }
    if (clients.length > 12) lines.push(`  … ${clients.length - 12} more`);
    return answer(lines.join('\n'), meter);
  }

  const lines = [q ? `${hits.length} routes match "${query}":` : `${all.length} routes (METHOD path  handler  ←client calls):`];
  for (const r of hits.slice(0, limit)) {
    meter.touch(r.loc!.file);
    const n = clientsOf(ctx, r).length;
    lines.push(`${r.name}  ${where(r)}${n ? `  ←${n}` : ''}`);
  }
  if (hits.length > limit) lines.push(`… ${hits.length - limit} more. Pass a query to narrow.`);
  const orphans = ctx.index.graph.nodes.filter((n) => n.kind === 'endpoint' && !(n.meta as { external?: boolean } | undefined)?.external && !(ctx.index.out.get(n.id) ?? []).some((e) => e.kind === 'http-calls'));
  if (!q && orphans.length) lines.push(`${orphans.length} client call${orphans.length === 1 ? '' : 's'} with no matching route: ${orphans.slice(0, 4).map((o) => `${o.name} ${where(o)}`).join('; ')}${orphans.length > 4 ? '…' : ''}`);
  return answer(lines.join('\n'), meter);
}
