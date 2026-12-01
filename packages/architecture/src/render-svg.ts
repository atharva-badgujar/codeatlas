/// <reference path="./dagre.d.ts" />
import dagre from 'dagre';
import type { Change, Diagram, DiagramEdge, DiagramNode, DiagramNodeKind, SequenceStep } from './model';

export interface SvgOptions {
  /**
   * `auto` follows the viewer's light or dark setting; `light` and `dark` force one. `inherit` writes no colours at all:
   * the page that embeds the SVG defines the `--ca-*` variables, so the diagram matches its own theme. Default `auto`.
   */
  theme?: 'auto' | 'light' | 'dark' | 'inherit';
  /** Draw the diagram's title at the top. Turn it off when the page around the diagram already shows it. Default true. */
  title?: boolean;
}

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const LIGHT = {
  bg: '#ffffff', card: '#ffffff', ink: '#0f172a', muted: '#64748b', line: '#94a3b8', stroke: '#cbd5e1', warn: '#dc2626', warnBg: '#fef2f2', add: '#15803d', del: '#b91c1c', mod: '#b45309',
  container: '#4f46e5', component: '#0f766e', datastore: '#b45309', broker: '#7c3aed', api: '#475569', outside: '#94a3b8',
};
const DARK = {
  bg: '#0b1220', card: '#111a2e', ink: '#e2e8f0', muted: '#94a3b8', line: '#64748b', stroke: '#263248', warn: '#f87171', warnBg: '#3b1219', add: '#4ade80', del: '#f87171', mod: '#fbbf24',
  container: '#818cf8', component: '#2dd4bf', datastore: '#fbbf24', broker: '#a78bfa', api: '#94a3b8', outside: '#64748b',
};

const vars = (t: typeof LIGHT): string =>
  `--ca-bg:${t.bg};--ca-card:${t.card};--ca-ink:${t.ink};--ca-muted:${t.muted};--ca-line:${t.line};--ca-stroke:${t.stroke};--ca-warn:${t.warn};--ca-warn-bg:${t.warnBg};--ca-add:${t.add};--ca-del:${t.del};--ca-mod:${t.mod};` +
  `--ca-c-container:${t.container};--ca-c-component:${t.component};--ca-c-datastore:${t.datastore};--ca-c-broker:${t.broker};--ca-c-api:${t.api};--ca-c-outside:${t.outside};`;

function styles(theme: NonNullable<SvgOptions['theme']>): string {
  const palette =
    theme === 'inherit' ? '' : theme === 'light' ?`svg{${vars(LIGHT)}}` : theme === 'dark' ? `svg{${vars(DARK)}}` : `svg{${vars(LIGHT)}}@media (prefers-color-scheme: dark){svg{${vars(DARK)}}}`;
  return (
    palette +
    `text{font-family:${FONT};fill:var(--ca-ink)}` +
    '.bg{fill:var(--ca-bg)}.card{fill:var(--ca-card);stroke:var(--ca-stroke);stroke-width:1}.dash{stroke-dasharray:5 4}' +
    '.title{font-size:15px;font-weight:650}.name{font-size:13.5px;font-weight:600}.sub{font-size:11px;fill:var(--ca-muted)}.lbl{font-size:11px;fill:var(--ca-muted)}' +
    '.edge{fill:none;stroke:var(--ca-line);stroke-width:1.5}.edge.warn{stroke:var(--ca-warn);stroke-width:2}.lblbg{fill:var(--ca-bg)}' +
    '.arrow{fill:var(--ca-line)}.arrow-warn{fill:var(--ca-warn)}.arrow-http{fill:var(--ca-c-container)}' +
    '.pill{fill:var(--ca-warn-bg);stroke:var(--ca-warn);stroke-width:1}.pilltxt{font-size:10px;font-weight:600;fill:var(--ca-warn)}' +
    '.life{stroke:var(--ca-stroke);stroke-width:1.2;stroke-dasharray:3 4}.http{fill:none;stroke:var(--ca-c-container);stroke-width:1.8}.call{fill:none;stroke:var(--ca-muted);stroke-width:1.4}' +
    '.legend{font-size:11px;fill:var(--ca-muted)}' +
    // Changes: colour is always paired with a border style and a symbol (+ added, − removed, ~ changed).
    '.node.added .card{stroke:var(--ca-add);stroke-width:2.6}.node.removed .card{stroke:var(--ca-del);stroke-width:2;stroke-dasharray:7 4}.node.removed{opacity:.72}.node.modified .card{stroke:var(--ca-mod);stroke-width:2.2;stroke-dasharray:2 3}' +
    '.chg{stroke:none}.chg.added{fill:var(--ca-add)}.chg.removed{fill:var(--ca-del)}.chg.modified{fill:var(--ca-mod)}.chgtxt{font-size:12px;font-weight:700;fill:var(--ca-bg);text-anchor:middle}' +
    '.edge.added{stroke:var(--ca-add);stroke-width:2.6}.edge.removed{stroke:var(--ca-del);stroke-dasharray:7 4;opacity:.8}.edge.modified{stroke:var(--ca-mod);stroke-width:2.2;stroke-dasharray:2 3}' +
    '.arrow-add{fill:var(--ca-add)}.arrow-del{fill:var(--ca-del)}.arrow-mod{fill:var(--ca-mod)}' +
    '.node,.step{cursor:pointer;outline:none}.node:hover .card,.node:focus-visible .card,.node.selected .card{stroke:var(--ca-ink);stroke-width:1.6}' +
    '.step .hit{fill:transparent}.step:hover .hit,.step:focus-visible .hit,.step.selected .hit{fill:var(--ca-card)}.step.selected .lbl{fill:var(--ca-ink);font-weight:600}'
  );
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const textWidth = (s: string, px: number): number => Math.ceil(s.length * px * 0.58);
const fit = (s: string, maxChars: number): string => (s.length > maxChars ? `${s.slice(0, Math.max(1, maxChars - 1))}…` : s);
const num = (n: number): string => String(Math.round(n * 10) / 10);

const accent = (kind: DiagramNodeKind): string =>
  ({
    container: 'var(--ca-c-container)', component: 'var(--ca-c-component)', datastore: 'var(--ca-c-datastore)', broker: 'var(--ca-c-broker)', 'external-api': 'var(--ca-c-api)', outside: 'var(--ca-c-outside)', participant: 'var(--ca-c-container)',
    terminal: 'var(--ca-c-outside)', exit: 'var(--ca-warn)', step: 'var(--ca-c-component)', decision: 'var(--ca-c-datastore)', loop: 'var(--ca-c-broker)',
  })[kind];

const defs = (): string =>
  '<defs>' +
  '<marker id="ca-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '<marker id="ca-arrow-warn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow-warn" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '<marker id="ca-arrow-http" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow-http" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '<marker id="ca-arrow-add" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow-add" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '<marker id="ca-arrow-del" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow-del" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '<marker id="ca-arrow-mod" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow-mod" d="M0,0 L10,5 L0,10 z"/></marker>' +
  '</defs>';

function frame(title: string, width: number, height: number, theme: NonNullable<SvgOptions['theme']>, body: string, titled = true): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(width)} ${num(height)}" width="${num(width)}" height="${num(height)}" role="img" aria-label="${esc(title)}">` +
    `<title>${esc(title)}</title><style>${styles(theme)}</style>${defs()}` +
    `<rect class="bg" width="${num(width)}" height="${num(height)}"/>` +
    `${titled ? `<text class="title" x="28" y="32">${esc(title)}</text>` : ''}${body}</svg>`
  );
}

/** A smooth line through the points dagre routed the edge along. */
function smooth(points: Array<{ x: number; y: number }>): string {
  if (points.length < 2) return '';
  let d = `M${num(points[0].x)},${num(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    d += ` Q${num(points[i].x)},${num(points[i].y)} ${num(mid.x)},${num(mid.y)}`;
  }
  const last = points[points.length - 1];
  return `${d} L${num(last.x)},${num(last.y)}`;
}

const HEADER = 52; // room for the title
const BARE = 14; // when the page around the diagram already says what it is
const NODE_H = 64;

function nodeSize(n: DiagramNode): { w: number; h: number } {
  const badge = n.badge ? textWidth(n.badge, 10) + 14 + 10 : 0;
  const w = Math.max(176, textWidth(n.title, 13.5) + 36 + badge, n.subtitle ? textWidth(n.subtitle, 11) + 36 : 0);
  return { w: Math.min(w, 340), h: NODE_H };
}

const CHANGE_WORD = { added: 'added', removed: 'removed', modified: 'changed' } as const;
const CHANGE_MARK = { added: '+', removed: '\u2212', modified: '~' } as const;

/** A round mark on the node's top-left corner, so a change reads without relying on colour. */
const changeGlyph = (change: Change, x: number, y: number): string =>
  `<circle class="chg ${change}" cx="${num(x)}" cy="${num(y)}" r="10"/><text class="chgtxt" x="${num(x)}" y="${num(y + 4.5)}">${CHANGE_MARK[change]}</text>`;

function drawNode(n: DiagramNode, cx: number, cy: number, w: number, h: number): string {
  const x = cx - w / 2;
  const y = cy - h / 2;
  const dashed = n.kind === 'outside' || n.kind === 'external-api';
  const color = accent(n.kind);
  let shape: string;
  let textY = y + 27;
  if (n.kind === 'datastore') {
    const ry = 8;
    shape =
      `<path class="card" d="M${num(x)},${num(y + ry)} V${num(y + h - ry)} A${num(w / 2)},${ry} 0 0 0 ${num(x + w)},${num(y + h - ry)} V${num(y + ry)}"/>` +
      `<ellipse class="card" cx="${num(cx)}" cy="${num(y + ry)}" rx="${num(w / 2)}" ry="${ry}"/>`;
    textY = y + 33;
  } else if (n.kind === 'decision') {
    const k = 18; // pointed sides: the flowchart diamond, widened to fit text
    shape = `<path class="card" d="M${num(x + k)},${num(y)} H${num(x + w - k)} L${num(x + w)},${num(cy)} L${num(x + w - k)},${num(y + h)} H${num(x + k)} L${num(x)},${num(cy)} Z"/>`;
  } else {
    const pill = n.kind === 'broker' || n.kind === 'terminal' || n.kind === 'exit';
    shape = `<rect class="card${dashed ? ' dash' : ''}" x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${pill ? h / 2 : 9}"${n.kind === 'exit' ? ' style="stroke:var(--ca-warn)"' : ''}/>`;
  }
  const bar = n.kind === 'datastore' || n.kind === 'broker' || n.kind === 'decision' || n.kind === 'terminal' || n.kind === 'exit' ? '' : `<rect x="${num(x)}" y="${num(y + 12)}" width="3.5" height="${num(h - 24)}" rx="1.75" fill="${color}"/>`;
  const left = n.kind === 'broker' || n.kind === 'decision' || n.kind === 'terminal' || n.kind === 'exit' ? x + 24 : x + 18;
  const badgeW = n.badge ? textWidth(n.badge, 10) + 14 : 0;
  const badge = n.badge
    ? `<rect class="pill" x="${num(x + w - badgeW - 10)}" y="${num(y + 10)}" width="${num(badgeW)}" height="18" rx="9"/>` +
      `<text class="pilltxt" x="${num(x + w - badgeW / 2 - 10)}" y="${num(y + 22.5)}" text-anchor="middle">${esc(n.badge)}</text>`
    : '';
  const maxChars = Math.floor((w - 36 - (n.badge ? badgeW + 10 : 0)) / 7.8);
  return (
    `<g class="node${n.change ? ` ${n.change}` : ''}" data-node="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(n.title)}${n.change ? `, ${CHANGE_WORD[n.change]}` : ''}">${shape}${bar}` +
    `<text class="name" x="${num(left)}" y="${num(textY)}">${esc(fit(n.title, maxChars))}</text>` +
    (n.subtitle ? `<text class="sub" x="${num(left)}" y="${num(textY + 18)}">${esc(fit(n.subtitle, Math.floor((w - 36) / 6.3)))}</text>` : '') +
    `${badge}${n.change ? changeGlyph(n.change, x, y) : ''}</g>`
  );
}

function legend(edges: DiagramEdge[], x: number, y: number, custom?: string[], changed = false): string {
  const items: string[] = custom ? [...custom] : [];
  if (!custom && edges.some((e) => e.style === 'solid')) items.push('solid: HTTP call or declared use');
  if (!custom && edges.some((e) => e.style === 'dashed' && !e.warn)) items.push('dashed: imports');
  if (!custom && edges.some((e) => e.warn)) items.push('red: part of an import cycle');
  if (edges.some((e) => e.change) || changed) items.push('+ added   \u2212 removed (dashed)   ~ changed (dotted)');
  return items.length ? `<text class="legend" x="${num(x)}" y="${num(y)}">${esc(items.join('   ·   '))}</text>` : '';
}

function renderGraph(d: Extract<Diagram, { type: 'graph' }>, theme: NonNullable<SvgOptions['theme']>, header: number): string {
  if (d.nodes.length === 0) return frame(d.title, 480, 120, theme, '<text class="sub" x="28" y="76">Nothing to show for this view.</text>');
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: d.direction ?? 'LR', ranksep: d.direction === 'TB' ? 46 : 110, nodesep: 38, edgesep: 24, marginx: 28, marginy: 12 });
  g.setDefaultEdgeLabel(() => ({}));
  const size = new Map(d.nodes.map((n) => [n.id, nodeSize(n)]));
  for (const n of d.nodes) g.setNode(n.id, { width: size.get(n.id)!.w, height: size.get(n.id)!.h });
  const edges = d.edges.map((e, i) => ({ e, name: String(i) })).filter(({ e }) => size.has(e.from) && size.has(e.to) && e.from !== e.to);
  for (const { e, name } of edges) {
    g.setEdge(e.from, e.to, e.label ? { width: textWidth(e.label, 11) + 14, height: 20, labelpos: 'c' } : {}, name);
  }
  dagre.layout(g);

  const out: string[] = [];
  for (const { e, name } of edges) {
    const laid = g.edge({ v: e.from, w: e.to, name });
    const kind = e.change ?? (e.warn ? 'warn' : '');
    const marker = e.change ? { added: 'ca-arrow-add', removed: 'ca-arrow-del', modified: 'ca-arrow-mod' }[e.change] : e.warn ? 'ca-arrow-warn' : 'ca-arrow';
    out.push(`<path class="edge${kind ? ` ${kind}` : ''}${e.style === 'dashed' ? ' dash' : ''}" d="${smooth(laid.points ?? [])}" marker-end="url(#${marker})"/>`);
    if (e.label && laid.x !== undefined && laid.y !== undefined) {
      const lw = textWidth(e.label, 11) + 12;
      out.push(
        `<rect class="lblbg" x="${num(laid.x - lw / 2)}" y="${num(laid.y - 10)}" width="${num(lw)}" height="20" rx="4"/>` +
          `<text class="lbl" x="${num(laid.x)}" y="${num(laid.y + 4)}" text-anchor="middle"${e.warn ? ' style="fill:var(--ca-warn)"' : ''}>${esc(e.label)}</text>`,
      );
    }
  }
  for (const n of d.nodes) {
    const p = g.node(n.id);
    out.push(drawNode(n, p.x!, p.y!, p.width, p.height));
  }
  const { width = 480, height = 120 } = g.graph();
  // Everything the layout produced moves down to make room for the title.
  const body = `<g transform="translate(0,${header})">${out.join('')}</g>${legend(d.edges, 28, header + height + 22, d.legend, d.nodes.some((n) => n.change))}`;
  return frame(d.title, Math.max(width, 480), header + height + 40, theme, body, header === HEADER);
}

function renderSequence(d: Extract<Diagram, { type: 'sequence' }>, theme: NonNullable<SvgOptions['theme']>, header: number): string {
  if (d.participants.length === 0) return frame(d.title, 480, 120, theme, '<text class="sub" x="28" y="76">Nothing to show for this view.</text>');
  const longest = d.steps.reduce((m, s) => Math.max(m, s.label.length), 0);
  const colW = Math.min(360, Math.max(210, Math.ceil(longest * 6.6) + 56));
  const xOf = new Map(d.participants.map((p, i) => [p.id, 28 + colW / 2 + i * colW]));
  const top = header + 6;
  const first = top + 44 + 34;
  const step = 46;
  const bottom = first + Math.max(d.steps.length, 1) * step;
  const width = 28 * 2 + colW * d.participants.length;

  const out: string[] = [];
  for (const p of d.participants) {
    const x = xOf.get(p.id)!;
    const w = colW - 36;
    out.push(
      `<line class="life" x1="${num(x)}" y1="${num(top + 44)}" x2="${num(x)}" y2="${num(bottom)}"/>` +
        `<rect class="card" x="${num(x - w / 2)}" y="${top}" width="${num(w)}" height="44" rx="9"/>` +
        `<rect x="${num(x - w / 2)}" y="${top + 10}" width="3.5" height="24" rx="1.75" fill="var(--ca-c-container)"/>` +
        `<text class="name" x="${num(x)}" y="${top + 27}" text-anchor="middle">${esc(fit(p.title, Math.floor((w - 24) / 7.8)))}</text>`,
    );
  }
  d.steps.forEach((s: SequenceStep, i) => {
    const y = first + i * step;
    const x1 = xOf.get(s.from)!;
    const x2 = xOf.get(s.to)!;
    const cls = s.kind === 'http' ? 'http' : 'call';
    const marker = s.kind === 'http' ? 'ca-arrow-http' : 'ca-arrow';
    const open = `<g class="step" data-step="${i}" tabindex="0" role="button" aria-label="Step ${i + 1}: ${esc(s.label)}">`;
    if (x1 === x2) {
      out.push(
        `${open}<rect class="hit" x="${num(x1 - 6)}" y="${num(y - 18)}" width="${num(colW / 2 + 40)}" height="38" rx="6"/>` +
          `<path class="${cls}" d="M${num(x1)},${num(y - 8)} h34 v16 h-34" marker-end="url(#${marker})"/>` +
          `<text class="lbl" x="${num(x1 + 42)}" y="${num(y + 4)}">${esc(fit(s.label, Math.floor((colW - 50) / 6.4)))}</text></g>`,
      );
    } else {
      const dir = x2 > x1 ? 1 : -1;
      out.push(
        `${open}<rect class="hit" x="${num(Math.min(x1, x2) - 6)}" y="${num(y - 22)}" width="${num(Math.abs(x2 - x1) + 12)}" height="32" rx="6"/>` +
          `<line class="${cls}" x1="${num(x1)}" y1="${num(y)}" x2="${num(x2 - dir * 1)}" y2="${num(y)}" marker-end="url(#${marker})"/>` +
          `<text class="lbl" x="${num((x1 + x2) / 2)}" y="${num(y - 8)}" text-anchor="middle">${esc(fit(s.label, Math.floor((Math.abs(x2 - x1) - 16) / 6.4)))}</text></g>`,
      );
    }
  });
  if (d.steps.length === 0) out.push(`<text class="sub" x="28" y="${first}">No calls were found for this route.</text>`);
  const key = d.steps.some((s) => s.kind === 'http') ? 'blue arrows cross the network (HTTP) · grey arrows are function calls' : 'arrows are function calls';
  out.push(`<text class="legend" x="28" y="${num(bottom + 30)}">${esc(key)}</text>`);
  return frame(d.title, width, bottom + 46, theme, out.join(''), header === HEADER);
}

/** A standalone SVG for a diagram. No scripts, no external files: safe to embed in a page, a README or a slide. */
export function renderSvg(diagram: Diagram, options: SvgOptions = {}): string {
  const theme = options.theme ?? 'auto';
  const header = options.title === false ? BARE : HEADER;
  return diagram.type === 'graph' ? renderGraph(diagram, theme, header) : renderSequence(diagram, theme, header);
}
