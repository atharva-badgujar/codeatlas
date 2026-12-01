import dagre from 'dagre';

/* Pure layout code for the graph views: positions and edge routes, no DOM. Unit-tested. */

export const CARD_H = 48;
export const HEADER_PAD = 52; // room above the first row for column headings

/** Card width from its title: roughly one 7px character per letter, clamped so columns stay tidy. */
export const cardWidth = (title, { min = 150, max = 270, extra = 64 } = {}) => Math.max(min, Math.min(max, Math.round(String(title).length * 7.4 + extra)));

/**
 * Layered left-to-right layout (importers on the left, what they import on the right). Items with no
 * link at all are not forced into the ranks: they go into a tidy grid underneath, so a repository whose
 * folders never import each other reads as a grid of cards instead of one long column.
 * `nodes`: [{ id, w, h }], `links`: [{ from, to }].
 */
export function layoutLayered(nodes, links, { ranksep = 120, nodesep = 26, gridGap = 18, gridWidth = 900 } = {}) {
  const ids = new Set(nodes.map((n) => n.id));
  const usable = links.filter((l) => ids.has(l.from) && ids.has(l.to) && l.from !== l.to);
  const touched = new Set(usable.flatMap((l) => [l.from, l.to]));
  const connected = nodes.filter((n) => touched.has(n.id));
  const loose = nodes.filter((n) => !touched.has(n.id));

  const placed = new Map();
  const routes = new Map();
  let width = 0;
  let height = 0;

  if (connected.length > 0) {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', ranksep, nodesep, edgesep: 14, marginx: 0, marginy: 0, ranker: 'network-simplex' });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of connected) g.setNode(n.id, { width: n.w, height: n.h });
    const seen = new Set();
    for (const l of usable) {
      const key = `${l.from}>${l.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      g.setEdge(l.from, l.to);
    }
    dagre.layout(g);
    for (const n of connected) {
      const p = g.node(n.id);
      placed.set(n.id, { x: p.x - n.w / 2, y: p.y - n.h / 2 + HEADER_PAD, w: n.w, h: n.h });
    }
    for (const e of g.edges()) routes.set(`${e.v}>${e.w}`, g.edge(e).points.map((p) => ({ x: p.x, y: p.y + HEADER_PAD })));
    width = g.graph().width;
    height = g.graph().height + HEADER_PAD;
  }

  let looseTop = null;
  if (loose.length > 0) {
    const gridTop = connected.length > 0 ? height + 56 : HEADER_PAD;
    looseTop = connected.length > 0 ? height + 18 : null;
    const limit = Math.max(width, gridWidth);
    let x = 0;
    let y = gridTop;
    let rowH = 0;
    for (const n of loose) {
      if (x > 0 && x + n.w > limit) {
        x = 0;
        y += rowH + gridGap;
        rowH = 0;
      }
      placed.set(n.id, { x, y, w: n.w, h: n.h });
      x += n.w + gridGap;
      rowH = Math.max(rowH, n.h);
      width = Math.max(width, x - gridGap);
    }
    height = y + rowH;
  }
  return { placed, routes, width, height, looseTop, hasLinks: connected.length > 0 };
}

/** Smooth SVG path through a polyline: straight bezier for two points, rounded bends for more. */
export function edgePath(points) {
  if (!points || points.length < 2) return '';
  const f = (n) => Math.round(n * 10) / 10;
  const [a, b] = [points[0], points[points.length - 1]];
  if (points.length === 2) {
    const dx = Math.max(24, Math.abs(b.x - a.x) / 2);
    return `M${f(a.x)},${f(a.y)} C${f(a.x + dx)},${f(a.y)} ${f(b.x - dx)},${f(b.y)} ${f(b.x)},${f(b.y)}`;
  }
  const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const first = mid(points[0], points[1]);
  let d = `M${f(a.x)},${f(a.y)} L${f(first.x)},${f(first.y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const m = mid(points[i], points[i + 1]);
    d += ` Q${f(points[i].x)},${f(points[i].y)} ${f(m.x)},${f(m.y)}`;
  }
  return `${d} L${f(b.x)},${f(b.y)}`;
}

/** Where to put a small label on an edge: the middle of its route. */
export function edgeMidpoint(points) {
  if (!points?.length) return { x: 0, y: 0 };
  const n = points.length;
  if (n % 2 === 1) return points[(n - 1) / 2];
  const a = points[n / 2 - 1];
  const b = points[n / 2];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Straight left-to-right route between two cards in neighbouring columns. */
export const portRoute = (from, to) => [
  { x: from.x + from.w, y: from.y + from.h / 2 },
  { x: to.x, y: to.y + to.h / 2 },
];

/**
 * Fixed columns for the call graph and request flow. `flow` is the output of `flowGraph`; every node already
 * has a column (`level`) and a row offset (`y`). Returns placed cards, routes and a heading per column.
 */
export function layoutColumns(flow, { cardW = 220, gap = 96, rowH = 58, label = () => '' } = {}) {
  const levels = [...new Set(flow.nodes.map((n) => n.level))].sort((a, b) => a - b);
  const minY = Math.min(0, ...flow.nodes.map((n) => n.y));
  const placed = new Map();
  for (const n of flow.nodes) {
    const col = levels.indexOf(n.level);
    placed.set(n.id, { x: col * (cardW + gap), y: HEADER_PAD + ((n.y - minY) / 54) * rowH, w: cardW, h: CARD_H });
  }
  const routes = new Map(flow.links.map((l) => [`${l.from}>${l.to}`, portRoute(placed.get(l.from), placed.get(l.to))]));
  const columns = levels.map((level, col) => {
    const members = flow.nodes.filter((n) => n.level === level);
    return { x: col * (cardW + gap), w: cardW, level, count: members.filter((n) => n.kind !== 'more').length, label: label(level, members) };
  });
  const width = levels.length * cardW + Math.max(0, levels.length - 1) * gap;
  const height = Math.max(0, ...[...placed.values()].map((p) => p.y + p.h));
  return { placed, routes, columns, width, height };
}

/** Plain-words heading for a column of the call graph. */
export const callColumnLabel = (level) => (level === 0 ? 'Selected function' : level < 0 ? (level === -1 ? 'Called by' : `Called by · ${-level} hops away`) : level === 1 ? 'Calls' : `Calls · ${level} hops away`);

/**
 * Plain-words heading for a column of the request flow. `ctx` holds the columns of the client call and the route,
 * so columns left of the client call read "Called by" and the ones right of the handler read "Calls".
 */
export function flowColumnLabel(level, members, ctx = {}) {
  const kinds = new Set(members.map((m) => m.kind));
  if (kinds.has('endpoint')) return 'Client call';
  if (kinds.has('route')) return 'Route';
  const first = ctx.client ?? ctx.route ?? 0;
  if (level < first) return first - level === 1 ? 'Called by' : `Called by · ${first - level} hops away`;
  const after = level - (ctx.route ?? first);
  return after === 1 ? 'Handler' : after === 2 ? 'Calls' : `Calls · ${after - 1} hops down`;
}
