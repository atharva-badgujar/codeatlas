import { findingSeverity } from '@codeatlas/core';

/* Pure view logic: no React, no DOM. Everything here is unit-tested. */

/* ------------------------------------------------------------------ URL state */

/** `#/findings?kind=x&q=y` -> { view: 'findings', params: { kind: 'x', q: 'y' } } */
export function parseHash(hash) {
  const raw = (hash || '').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const params = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  return { view: path || '', params };
}

export function formatHash(view, params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== false) q.set(k, String(v));
  }
  const s = q.toString();
  return `#/${view}${s ? `?${s}` : ''}`;
}

/** `server.js:10-20` <-> { file, startLine, endLine } */
export function parseSrc(src) {
  if (!src) return null;
  const m = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(src);
  if (!m || !m[1]) return null;
  const startLine = m[2] ? Number(m[2]) : undefined;
  return { file: m[1], startLine, endLine: m[3] ? Number(m[3]) : startLine };
}

export function formatSrc(loc) {
  if (!loc) return '';
  if (!loc.startLine) return loc.file;
  return loc.endLine && loc.endLine !== loc.startLine ? `${loc.file}:${loc.startLine}-${loc.endLine}` : `${loc.file}:${loc.startLine}`;
}

/* -------------------------------------------------------------- Folder graph */

const topOf = (name) => (name.includes('/') ? name.split('/')[0] : name);

/**
 * Imports aggregated to the level of `scope` (a folder path, '' = repository root).
 * Folders become single nodes, so a 200-file repository is a 10-node picture. Links to code outside
 * the scope are drawn as a few "outside" nodes. Never more than `cap` items are returned.
 */
export function moduleGraph(data, scope = '', { cap = 40, ghostCap = 6, onlyCycles = false } = {}) {
  const prefix = scope ? `${scope}/` : '';
  const children = new Map();
  const owner = new Map(); // file node id -> child

  for (const f of data.graph.nodes) {
    if (f.kind !== 'file' || !f.name.startsWith(prefix)) continue;
    const parts = f.name.slice(prefix.length).split('/');
    const isDir = parts.length > 1;
    const id = isDir ? `dir:${prefix}${parts[0]}` : f.id;
    let child = children.get(id);
    if (!child) {
      child = { id, label: parts[0], kind: isDir ? 'dir' : 'file', path: isDir ? `${prefix}${parts[0]}` : f.name, files: [] };
      children.set(id, child);
    }
    child.files.push(f);
  }

  const findingsOf = (child) => child.files.reduce((a, f) => a + (data.findingsByFile.get(f.name) ?? 0), 0);
  let hidden = 0;
  let list = [...children.values()];
  if (list.length > cap) {
    const ranked = [...list].sort((a, b) => b.files.length + 3 * findingsOf(b) - (a.files.length + 3 * findingsOf(a)) || (a.id < b.id ? -1 : 1));
    const keep = new Set(ranked.slice(0, cap - 1).map((c) => c.id));
    const more = { id: `more:${prefix}`, label: '', kind: 'more', path: scope, files: [] };
    for (const c of list) if (!keep.has(c.id)) more.files.push(...c.files);
    hidden = list.length - keep.size;
    more.label = `+${hidden} more`;
    list = [...list.filter((c) => keep.has(c.id)), more];
  }
  for (const c of list) for (const f of c.files) owner.set(f.id, c);

  const links = new Map();
  const ghosts = new Map();
  const bump = (map, key, patch) => {
    const cur = map.get(key) ?? { count: 0, lazy: 0, deferred: 0, cycle: false, ...patch };
    cur.count += 1;
    return cur;
  };
  const addLink = (from, to, e) => {
    const key = `${from}>${to}`;
    const cur = bump(links, key, { from, to });
    if (e.label === 'lazy') cur.lazy += 1;
    if (e.label === 'deferred') cur.deferred += 1;
    if (data.cycleOf.get(e.from) !== undefined && data.cycleOf.get(e.from) === data.cycleOf.get(e.to)) cur.cycle = true;
    links.set(key, cur);
  };

  for (const e of data.graph.edges) {
    if (e.kind !== 'imports') continue;
    const a = owner.get(e.from);
    const b = owner.get(e.to);
    if (a && b) {
      if (a !== b) addLink(a.id, b.id, e);
    } else if (a || b) {
      const outsideNode = data.byId.get(a ? e.to : e.from);
      if (!outsideNode) continue;
      const g = `out:${topOf(outsideNode.name)}`;
      if (!ghosts.has(g)) ghosts.set(g, { id: g, label: topOf(outsideNode.name), kind: 'outside', path: topOf(outsideNode.name), weight: 0 });
      ghosts.get(g).weight += 1;
      if (a) addLink(a.id, g, e);
      else addLink(g, b.id, e);
    }
  }

  // Keep only the busiest outside neighbours.
  const keepGhost = new Set([...ghosts.values()].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1)).slice(0, ghostCap).map((g) => g.id));
  let linkList = [...links.values()].filter((l) => ![l.from, l.to].some((id) => id.startsWith('out:') && !keepGhost.has(id)));
  if (onlyCycles) linkList = linkList.filter((l) => l.cycle);
  const used = new Set(linkList.flatMap((l) => [l.from, l.to]));

  const nodes = [
    ...list.filter((c) => !onlyCycles || used.has(c.id)).map((c) => ({
      id: c.id,
      label: c.label,
      kind: c.kind,
      path: c.path,
      files: c.files.length,
      findings: findingsOf(c),
      cycle: c.files.some((f) => data.cycleOf.has(f.id)),
    })),
    ...[...ghosts.values()].filter((g) => keepGhost.has(g.id) && (!onlyCycles || used.has(g.id))).map((g) => ({
      id: g.id, label: g.label, kind: 'outside', path: g.path, files: 0, findings: 0, cycle: false,
    })),
  ];
  return {
    nodes,
    links: linkList.sort((a, b) => (a.from + a.to < b.from + b.to ? -1 : 1)),
    hidden,
    fileCount: [...children.values()].reduce((a, c) => a + c.files.length, 0),
  };
}

/** Breadcrumb segments for a scope path: [{label, path}] starting with the repository root. */
export function breadcrumbs(scope, rootLabel) {
  const out = [{ label: rootLabel, path: '' }];
  let acc = '';
  for (const part of scope ? scope.split('/') : []) {
    acc = acc ? `${acc}/${part}` : part;
    out.push({ label: part, path: acc });
  }
  return out;
}

/* ------------------------------------------------------------- Request flow */

const FWD = new Set(['handles', 'calls', 'references', 'http-calls']);
const BWD = new Set(['calls', 'references', 'http-calls']);
const KIND_RANK = { endpoint: 0, route: 1, function: 2, class: 3, file: 4 };

/**
 * Left-to-right flow around `startId`: callers and client calls on the left, the route in the middle,
 * handler and the functions it calls on the right. Every node gets a fixed column, so the picture
 * is a tidy grid instead of a force layout. Only links between neighbouring columns are drawn.
 */
export function flowGraph(data, startId, { forward = 4, backward = 3, perColumn = 12, colWidth = 235, rowHeight = 54, httpLinks = true, unknown = false } = {}) {
  const fwd = httpLinks ? FWD : new Set(['handles', 'calls', 'references']);
  const bwd = httpLinks ? BWD : new Set(['calls', 'references']);
  const level = new Map([[startId, 0]]);
  const walk = (kinds, step, hops, sign) => {
    let frontier = [startId];
    for (let d = 1; d <= hops && frontier.length; d += 1) {
      const next = [];
      for (const id of frontier) {
        for (const e of step(id)) {
          const other = sign > 0 ? e.to : e.from;
          const n = data.byId.get(other);
          if (!kinds.has(e.kind) || !n || (n.kind === 'unknown' && !unknown) || n.kind === 'file' || level.has(other)) continue;
          level.set(other, sign * d);
          next.push(other);
        }
      }
      frontier = next;
    }
  };
  walk(fwd, (id) => data.out.get(id) ?? [], forward, 1);
  walk(bwd, (id) => data.inn.get(id) ?? [], backward, -1);

  const columns = new Map();
  for (const [id, l] of level) columns.set(l, [...(columns.get(l) ?? []), id]);
  const rank = (id) => KIND_RANK[data.byId.get(id).kind] ?? 9;
  const kept = new Set();
  const nodes = [];
  const levels = [...columns.keys()].sort((a, b) => a - b);
  const minLevel = levels[0] ?? 0;
  let hiddenNodes = 0;

  for (const l of levels) {
    const ids = columns.get(l).sort((a, b) => rank(a) - rank(b) || (data.byId.get(a).name < data.byId.get(b).name ? -1 : 1));
    const shown = ids.slice(0, id0(l, startId, perColumn));
    const extra = ids.length - shown.length;
    const rows = shown.length + (extra > 0 ? 1 : 0);
    shown.forEach((id, i) => {
      kept.add(id);
      const n = data.byId.get(id);
      nodes.push({ id, label: n.name, kind: n.kind, level: l, x: (l - minLevel) * colWidth, y: (i - (rows - 1) / 2) * rowHeight, loc: n.loc });
    });
    if (extra > 0) {
      hiddenNodes += extra;
      nodes.push({ id: `more:${l}`, label: `+${extra} more`, kind: 'more', level: l, x: (l - minLevel) * colWidth, y: (shown.length - (rows - 1) / 2) * rowHeight });
    }
  }

  const links = [];
  let crossLinks = 0;
  for (const e of data.graph.edges) {
    if (!kept.has(e.from) || !kept.has(e.to) || !fwd.has(e.kind)) continue;
    if (level.get(e.to) === level.get(e.from) + 1) links.push({ from: e.from, to: e.to, kind: e.kind, confidence: e.confidence });
    else crossLinks += 1;
  }
  return { nodes, links, hiddenNodes, crossLinks, startId };
}

// The start node's column is never truncated, so the selected thing is always shown in full.
const id0 = (l, _start, perColumn) => (l === 0 ? Math.max(perColumn, 1) : perColumn);

/* ----------------------------------------------------------- Call neighbourhood */

export function callNeighbourhood(data, startId, { depth = 1, direction = 'both', unknown = false, cap = 40 } = {}) {
  const kinds = ['calls', 'references', 'handles'];
  // `cap` counts the start node too, as the viewer always has.
  const { reached, truncated } = data.index.reach(startId, {
    direction,
    kinds,
    hops: depth,
    skip: (n) => n.kind === 'file' || (!unknown && n.kind === 'unknown'),
    cap: cap - 1,
  });
  const ids = [startId, ...reached.map((r) => r.node.id)];
  const idSet = new Set(ids);
  const links = data.graph.edges
    .filter((e) => kinds.includes(e.kind) && idSet.has(e.from) && idSet.has(e.to))
    .map((e) => ({ from: e.from, to: e.to, kind: e.kind, confidence: e.confidence }));
  return { ids, links, truncated };
}

/* -------------------------------------------------------------------- Search */

/** One flat list of everything a person might want to jump to. */
export function buildSearchIndex(data) {
  const items = [];
  for (const n of data.graph.nodes) {
    if (n.kind === 'file') items.push({ type: 'file', id: n.id, label: n.name, sub: n.language ?? '', file: n.name });
    else if (n.kind === 'function' && !n.meta?.anonymous) items.push({ type: 'function', id: n.id, label: n.name, sub: n.loc?.file ?? '', file: n.loc?.file, line: n.loc?.startLine });
    else if (n.kind === 'route') items.push({ type: 'route', id: n.id, label: n.name, sub: n.loc?.file ?? '', file: n.loc?.file, line: n.loc?.startLine });
    else if (n.kind === 'endpoint') items.push({ type: 'endpoint', id: n.id, label: n.name, sub: n.loc?.file ?? '', file: n.loc?.file, line: n.loc?.startLine });
  }
  for (const f of data.findings) items.push({ type: 'finding', id: f.id, label: f.title, sub: f.certainty, file: f.evidence[0]?.file, line: f.evidence[0]?.startLine });
  return items;
}

/** Ranks by: exact, prefix, word start, substring. Case-insensitive; empty query returns nothing. */
export function searchItems(items, query, limit = 14) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored = [];
  for (const item of items) {
    const label = item.label.toLowerCase();
    const base = label.split('/').pop();
    let score = -1;
    if (label === q || base === q) score = 100;
    else if (base.startsWith(q)) score = 80;
    else if (label.startsWith(q)) score = 70;
    else if (new RegExp(`[\\s/._:-]${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(label)) score = 55;
    else if (label.includes(q)) score = 40;
    else if (item.sub && item.sub.toLowerCase().includes(q)) score = 15;
    if (score < 0) continue;
    scored.push({ item, score: score - Math.min(label.length, 60) / 100 });
  }
  scored.sort((a, b) => b.score - a.score || (a.item.label < b.item.label ? -1 : 1));
  return scored.slice(0, limit).map((s) => s.item);
}

/* ------------------------------------------------------------------- Colours */

const parseHex = (hex) => {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};

/** Blend colour `a` over `b` by `t` (0..1); both `#rrggbb`. Used for tints in the canvas, which cannot use CSS. */
export function mix(a, b, t) {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  const to = (x, y) => Math.round(x * t + y * (1 - t)).toString(16).padStart(2, '0');
  return `#${to(ar, br)}${to(ag, bg)}${to(ab, bb)}`;
}

/* ------------------------------------------------------------------- Format */

export const shortRoot = (root) => root.split('/').filter(Boolean).slice(-2).join('/');
export const splitPath = (p) => {
  const i = p.lastIndexOf('/');
  return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
};

/* ------------------------------------------------------------ Review wording */

/** How serious a finding is (importance), from `@codeatlas/core`. Not the same as how sure the tool is. */
const SEVERITY_LABEL = { major: { label: 'Major', cls: 'major' }, minor: { label: 'Minor', cls: 'minor' }, nitpick: { label: 'Nitpick', cls: 'nitpick' } };
const KIND_LABEL = { 'import-cycle': 'Potential issue', 'unmatched-endpoint': 'Potential issue', 'auth-issue': 'Security issue', 'unused-function': 'Refactor suggestion', 'duplicate-code': 'Refactor suggestion' };

/** `{ label: 'Major', cls: 'major', kind: 'Potential issue' }` for a finding. */
export const severityOf = (f) => ({ ...SEVERITY_LABEL[findingSeverity(f)], kind: KIND_LABEL[f.kind] ?? 'Potential issue' });
export const sevKey = (f) => findingSeverity(f);

export const COMMENT_SEVERITY = {
  high: { label: 'Major', cls: 'major', kind: 'Potential issue' },
  medium: { label: 'Minor', cls: 'minor', kind: 'Potential issue' },
  info: { label: 'Info', cls: 'note', kind: 'Heads-up' },
};

/** Plain instruction text a person can paste into an AI coding agent. Built from the finding, no AI involved. */
export function agentPrompt({ title, file, line, body }) {
  const where = file ? `In ${file}${line ? ` around line ${line}` : ''}: ` : '';
  return (
    `${where}${title}.${body ? ` ${body}` : ''}\n\n` +
    'Verify this is a real problem by reading the code and its callers. If it is, fix it with the smallest change that keeps behaviour the same. ' +
    'Do not change unrelated code, and run the tests afterwards.'
  );
}

/** A rough size of the review, from the amount of change and the new findings. An estimate, not a promise. */
export function reviewEffort(s) {
  const points =
    s.filesChanged + 0.5 * (s.functionsAdded + s.functionsModified + s.functionsRemoved) + 3 * s.newFindings + 2 * (s.routesAdded + s.routesRemoved);
  const level = points < 6 ? 1 : points < 18 ? 2 : points < 40 ? 3 : points < 80 ? 4 : 5;
  const minutes = Math.min(90, Math.max(5, Math.round((3 + points * 0.9) / 5) * 5));
  return { level, label: ['Very low', 'Low', 'Moderate', 'High', 'Very high'][level - 1], minutes };
}

/** "12: const x = 1;" lines (as stored in review comments) -> [{ no, text }] */
export function parseSnippet(lines) {
  return (lines ?? []).map((l) => {
    const m = /^(\d+): ?(.*)$/.exec(l);
    return m ? { no: Number(m[1]), text: m[2] } : { no: 0, text: l };
  });
}

/* -------------------------------------------------------------- Issue queries */

const KIND_ALIAS = {
  cycle: 'import-cycle', cycles: 'import-cycle', 'import-cycle': 'import-cycle',
  duplicate: 'duplicate-code', duplicates: 'duplicate-code', 'duplicate-code': 'duplicate-code',
  unused: 'unused-function', 'unused-function': 'unused-function',
  endpoint: 'unmatched-endpoint', route: 'unmatched-endpoint', 'unmatched-endpoint': 'unmatched-endpoint',
  auth: 'auth-issue', login: 'auth-issue', security: 'auth-issue', 'auth-issue': 'auth-issue',
};

/** GitHub-style query: `is:open severity:major kind:duplicate file:server/ free text`. */
export function parseQuery(q = '') {
  const out = { state: 'open', severity: '', kind: '', file: '', text: '' };
  const words = [];
  for (const tok of q.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(is|severity|kind|file):(.*)$/i.exec(tok);
    if (!m) {
      words.push(tok);
      continue;
    }
    const key = m[1].toLowerCase();
    const val = m[2];
    if (key === 'is') out.state = ['open', 'dismissed', 'all'].includes(val.toLowerCase()) ? val.toLowerCase() : 'open';
    else if (key === 'severity') out.severity = val.toLowerCase();
    else if (key === 'kind') out.kind = KIND_ALIAS[val.toLowerCase()] ?? val.toLowerCase();
    else out.file = val;
  }
  out.text = words.join(' ').toLowerCase();
  return out;
}

/** Set (or with an empty value, remove) one `key:value` token, keeping the rest of the query. */
export function setQueryToken(q, key, value) {
  const rest = q.trim().split(/\s+/).filter((t) => t && !t.toLowerCase().startsWith(`${key}:`));
  return [...(value ? [`${key}:${value}`] : []), ...rest].join(' ');
}

const SEV_RANK = { major: 0, minor: 1, nitpick: 2 };

export function filterIssues(findings, triage, query, sort = 'severity') {
  const list = findings.filter((f) => {
    const dismissed = Boolean(triage?.[f.id]);
    if (query.state === 'open' && dismissed) return false;
    if (query.state === 'dismissed' && !dismissed) return false;
    if (query.severity && sevKey(f) !== query.severity) return false;
    if (query.kind && f.kind !== query.kind) return false;
    if (query.file && !f.evidence.some((l) => l.file.includes(query.file))) return false;
    if (query.text && !`${f.title} ${f.detail} ${f.evidence.map((l) => l.file).join(' ')}`.toLowerCase().includes(query.text)) return false;
    return true;
  });
  const file = (f) => f.evidence[0]?.file ?? '';
  return list.sort((a, b) =>
    sort === 'file'
      ? (file(a) < file(b) ? -1 : file(a) > file(b) ? 1 : 0) || (a.evidence[0]?.startLine ?? 0) - (b.evidence[0]?.startLine ?? 0)
      : sort === 'kind'
        ? (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || SEV_RANK[sevKey(a)] - SEV_RANK[sevKey(b)]
        : SEV_RANK[sevKey(a)] - SEV_RANK[sevKey(b)] || (file(a) < file(b) ? -1 : file(a) > file(b) ? 1 : 0),
  );
}

/** Open issues per file, with the worst severity: drives the file tree badges. */
export function issuesByFile(findings, triage) {
  const map = new Map();
  for (const f of findings) {
    if (triage?.[f.id]) continue;
    for (const file of new Set(f.evidence.map((l) => l.file))) {
      const cur = map.get(file) ?? { count: 0, worst: 'nitpick' };
      cur.count += 1;
      if (SEV_RANK[sevKey(f)] < SEV_RANK[cur.worst]) cur.worst = sevKey(f);
      map.set(file, cur);
    }
  }
  return map;
}

/* ------------------------------------------------------------- MCP set-up text */

/** Same snippets as `codeatlas mcp --print-config` (cli/src/mcp.ts mcpConfigs); keep the two in step. */
export function mcpSnippets(project, command) {
  const [cmd, ...pre] = command;
  const args = [...pre, 'mcp', project];
  const q = (s) => (/^[\w./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  return [
    { client: 'Claude Code', where: 'Run in a terminal', text: `claude mcp add codeatlas -- ${[cmd, ...args].map(q).join(' ')}` },
    { client: 'Codex', where: '~/.codex/config.toml', text: `[mcp_servers.codeatlas]\ncommand = ${JSON.stringify(cmd)}\nargs = ${JSON.stringify(args)}` },
    { client: 'OpenCode', where: 'opencode.json', text: JSON.stringify({ $schema: 'https://opencode.ai/config.json', mcp: { codeatlas: { type: 'local', command: [cmd, ...args], enabled: true } } }, null, 2) },
    { client: 'Cursor', where: '.cursor/mcp.json', text: JSON.stringify({ mcpServers: { codeatlas: { command: cmd, args } } }, null, 2) },
    { client: 'Other clients', where: 'Your client’s MCP config', text: JSON.stringify({ mcpServers: { codeatlas: { command: cmd, args } } }, null, 2) },
  ];
}

/**
 * Finding titles carry full paths (good for agents and the CLI). On screen a file name reads better, so paths in a
 * title shrink to their file name, unless two of them would then look the same.
 */
export function shortTitle(title) {
  const paths = title.match(/(?:[\w@.-]+\/)+[\w@.-]+/g) ?? [];
  const bases = paths.map((p) => p.split('/').pop());
  if (paths.length === 0 || new Set(bases).size !== bases.length) return title;
  return paths.reduce((t, p) => t.split(p).join(p.split('/').pop()), title);
}

/**
 * The changed functions of a review in reading order: things called from outside the change first (routes, exports,
 * entry points), then what they call, so each stop explains the next. A topological order over the calls between
 * changed functions; cycles and unconnected changes follow by file and line. Each stop lists the changed code it calls.
 */
export function changeTour(data) {
  const r = data.review;
  if (!r) return [];
  const changed = [...r.functions.added.map((f) => ({ ...f, status: 'added' })), ...r.functions.modified.map((f) => ({ ...f, status: 'modified' }))];
  const nodeOf = (f) => data.graph.nodes.find((n) => n.kind === 'function' && n.loc?.file === f.file && n.name === f.name);
  const stops = changed.map((f) => ({ ...f, node: nodeOf(f) })).filter((s) => s.node);
  const ids = new Set(stops.map((s) => s.node.id));
  const calls = new Map(stops.map((s) => [s.node.id, []]));
  const indegree = new Map(stops.map((s) => [s.node.id, 0]));
  for (const e of data.graph.edges) {
    if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'handles') continue;
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    if (calls.get(e.from).includes(e.to)) continue;
    calls.get(e.from).push(e.to);
    indegree.set(e.to, indegree.get(e.to) + 1);
  }
  const byPlace = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  const stopOf = new Map(stops.map((s) => [s.node.id, s]));
  const order = [];
  const ready = stops.filter((s) => indegree.get(s.node.id) === 0).sort(byPlace);
  const done = new Set();
  while (ready.length || order.length < stops.length) {
    const next = ready.shift() ?? stops.filter((s) => !done.has(s.node.id)).sort(byPlace)[0]; // a cycle: take the first left
    if (!next || done.has(next.node.id)) { if (!next) break; continue; }
    done.add(next.node.id);
    order.push({ ...next, calls: calls.get(next.node.id).map((id) => stopOf.get(id).name) });
    for (const to of calls.get(next.node.id)) {
      indegree.set(to, indegree.get(to) - 1);
      if (indegree.get(to) === 0 && !done.has(to)) { ready.push(stopOf.get(to)); ready.sort(byPlace); }
    }
  }
  return order;
}
