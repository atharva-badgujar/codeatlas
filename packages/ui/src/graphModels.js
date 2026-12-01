import { baseName } from './data.js';
import { CARD_H, callColumnLabel, cardWidth, flowColumnLabel, layoutColumns, layoutLayered } from './graphLayout.js';

/* Turns view data (folders, calls, flows) into the cards and edges the canvas draws. Pure, unit-tested. */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const where = (loc) => (loc ? `${baseName(loc.file)}:${loc.startLine}` : '');

/** One card for a graph node (function, route, client call, unresolved call or a "+N more" stub). */
export function nodeCard(data, node, extra = {}) {
  const n = node.kind ? node : data.byId.get(node.id);
  const findings = data.findingsByNode.get(n.id)?.length ?? 0;
  const base = { id: n.id, kind: n.kind, badge: findings, badgeTone: 'warn', ...extra };
  if (n.kind === 'route' || n.kind === 'endpoint') {
    const method = String(n.meta?.method ?? n.name.split(' ')[0]);
    const path = String(n.meta?.path ?? n.name.slice(method.length + 1));
    return { ...base, method, title: path, sub: where(n.loc), w: 244, h: CARD_H };
  }
  if (n.kind === 'unknown') return { ...base, title: n.name, sub: 'could not be resolved', dashed: true, w: 220, h: CARD_H };
  return { ...base, title: n.name, sub: where(n.loc), w: 244, h: CARD_H };
}

/** Folders and files for the dependency view, laid out in layers with loose items in a grid below. */
export function depsModel(data, mg) {
  const cards = mg.nodes.map((n) => {
    const title = n.kind === 'dir' || n.kind === 'outside' ? `${n.label}/` : n.label;
    const sub = n.kind === 'dir' ? plural(n.files, 'file') : n.kind === 'file' ? plural(data.functionsByFile.get(n.path) ?? 0, 'function') : n.kind === 'outside' ? 'outside this folder' : '';
    return {
      id: n.id, kind: n.kind, title: n.kind === 'more' ? n.label : title, sub, badge: n.findings, badgeTone: 'warn', cycle: n.cycle, dashed: n.kind === 'outside' || n.kind === 'more',
      w: cardWidth(title), h: CARD_H,
    };
  });
  const layout = layoutLayered(cards, mg.links, { ranksep: 78, nodesep: 20 });
  const degree = new Map();
  for (const l of mg.links) for (const id of [l.from, l.to]) degree.set(id, (degree.get(id) ?? 0) + l.count);
  const startId = [...degree.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  const placed = cards.map((c) => ({ ...c, ...layout.placed.get(c.id) }));
  const edges = mg.links
    .filter((l) => layout.routes.has(`${l.from}>${l.to}`))
    .map((l) => ({
      id: `${l.from}>${l.to}`, from: l.from, to: l.to, points: layout.routes.get(`${l.from}>${l.to}`), count: l.count, cycle: l.cycle,
      style: l.lazy === l.count ? 'dashed' : l.deferred === l.count ? 'dotted' : 'solid',
      label: `${plural(l.count, 'import')}${l.lazy ? `, ${l.lazy} loaded on demand` : ''}${l.deferred ? `, ${l.deferred} only used inside functions` : ''}${l.cycle ? ' (part of a circular import)' : ''}`,
    }));
  const captions = layout.hasLinks && layout.looseTop != null ? [{ y: layout.looseTop, text: 'Not connected to anything in this view' }] : [];
  return { cards: placed, edges, width: layout.width, height: layout.height, captions, columns: undefined, hasLinks: layout.hasLinks, startId };
}

/** Fixed-column graph around one node: used by the call graph and the request flow. */
export function columnsModel(data, flow, mode) {
  const levelOf = (kind) => flow.nodes.find((n) => n.kind === kind)?.level;
  const ctx = { client: levelOf('endpoint'), route: levelOf('route') };
  const layout = layoutColumns(flow, { label: mode === 'flow' ? (level, members) => flowColumnLabel(level, members, ctx) : callColumnLabel });
  const cards = flow.nodes.map((fn) => {
    const p = layout.placed.get(fn.id);
    if (fn.kind === 'more') return { id: fn.id, kind: 'more', title: fn.label, sub: 'click to show more', dashed: true, ...p };
    return { ...nodeCard(data, data.byId.get(fn.id)), ...p };
  });
  const seen = new Set();
  const edges = [];
  for (const l of flow.links) {
    const id = `${l.from}>${l.to}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({
      id, from: l.from, to: l.to, points: layout.routes.get(id), count: 1, style: l.confidence === 'heuristic' ? 'dashed' : 'solid',
      label: { handles: 'handled by', calls: 'calls', references: 'passes as a callback', 'http-calls': 'sends a request to' }[l.kind] ?? l.kind,
    });
  }
  const columns = layout.columns.map((c) => ({ x: c.x, w: c.w, label: c.label, sub: c.count ? plural(c.count, 'item') : '' }));
  return { cards, edges, columns, width: layout.width, height: layout.height };
}

/** Small layered graph of a set of functions and the calls between them (used by the review page). */
export function functionsModel(data, ids, changed) {
  const set = new Set(ids);
  const cards = ids.map((id) => ({ ...nodeCard(data, data.byId.get(id)), cycle: false, dashed: false, w: cardWidth(data.byId.get(id).name, { min: 180, max: 270 }) }));
  const links = data.graph.edges.filter((e) => ['calls', 'references', 'handles'].includes(e.kind) && set.has(e.from) && set.has(e.to) && e.from !== e.to);
  const layout = layoutLayered(cards, links, { ranksep: 90 });
  const placed = cards.map((c) => ({ ...c, ...layout.placed.get(c.id), sub: changed.has(c.id) ? `changed · ${c.sub}` : c.sub }));
  const edges = links
    .filter((e) => layout.routes.has(`${e.from}>${e.to}`))
    .map((e) => ({ id: `${e.from}>${e.to}`, from: e.from, to: e.to, points: layout.routes.get(`${e.from}>${e.to}`), count: 1, style: e.confidence === 'heuristic' ? 'dashed' : 'solid', label: e.kind }));
  return { cards: placed, edges, width: layout.width, height: layout.height, captions: [] };
}
