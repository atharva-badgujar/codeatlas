/* Where am I, where have I been. Pure functions; App.jsx owns the state and storage. */
import { formatHash } from './logic.js';

const SECTION = { system: 'System', flows: 'Flows', maps: 'Maps', review: 'Review', overview: 'Overview', issues: 'Issues', issue: 'Issues', code: 'Code', graph: 'Graph', insights: 'Insights', agents: 'Agents' };
const GRAPH = { deps: 'Imports', calls: 'Calls', flow: 'Request flow', map: 'Map' };

const base = (p) => p.split('/').pop();

/**
 * Describe a route for the top bar and the history lists.
 * Returns { key, title, section, crumbs: [{label, href?}] }; the last crumb is the current place and has no href.
 * `key` identifies the place (not its filters), so revisiting it moves it to the top of "Recent" instead of adding a copy.
 */
export function describeRoute(view, params, data) {
  const node = (id) => data.graph.nodes.find((n) => n.id === id);
  const section = SECTION[view] ?? 'Overview';
  const home = { label: section, href: formatHash(view === 'issue' ? 'issues' : view) };
  const here = (label, extra = []) => [home, ...extra, { label }];

  if (view === 'issue') {
    const f = data.findings.find((x) => x.id === params.id);
    const title = f ? f.title ?? f.message ?? f.kind : 'Issue';
    return { key: `issue:${params.id}`, title, section, crumbs: here(title) };
  }
  if (view === 'code' && params.file) {
    const parts = params.file.split('/');
    const file = parts.pop();
    // The folders are plain labels; the container they belong to opens in System.
    const owner = (data.architecture?.containers ?? []).filter((c) => c.path && (params.file === c.path || params.file.startsWith(`${c.path}/`))).sort((x, y) => y.path.length - x.path.length)[0];
    const dirs = parts.map((label, i) => ({ label, href: owner && parts.slice(0, i + 1).join('/') === owner.path ? formatHash('system', { c: owner.path }) : undefined }));
    return { key: `code:${params.file}`, title: file, section, crumbs: [home, ...dirs, { label: file + (params.line ? `:${params.line}` : '') }] };
  }
  if (view === 'flows' && params.route) {
    const n = node(params.route);
    const title = n?.name ?? 'Route';
    return { key: `flows:${params.route}`, title, section, crumbs: here(title) };
  }
  if (view === 'maps' && params.t) {
    const n = node(params.t);
    const title = n?.name ?? 'Map';
    const mode = params.m === 'imports' ? 'Imports' : 'Calls';
    const where = n?.loc?.file ? [{ label: base(n.loc.file), href: formatHash('code', { file: n.loc.file, line: n.loc.startLine }) }] : [];
    return { key: `maps:${params.m ?? 'calls'}:${params.t}`, title: `${title} (${mode.toLowerCase()})`, section, crumbs: [home, { label: mode, href: formatHash('maps', { m: params.m }) }, ...where, { label: title }] };
  }
  if (view === 'graph') {
    const g = GRAPH[params.g] ?? GRAPH.deps;
    const n = params.focus ? node(params.focus) : null;
    return { key: `graph:${params.g ?? 'deps'}:${params.focus ?? ''}`, title: n ? `${n.name} (${g.toLowerCase()})` : g, section, crumbs: n ? [home, { label: g, href: formatHash('graph', { g: params.g }) }, { label: n.name }] : [home, { label: g }] };
  }
  if (view === 'insights') {
    const TAB = { areas: 'Areas', data: 'Data', hotspots: 'Hotspots', flowchart: 'Flowchart', agent: 'Agent activity' };
    const tab = TAB[params.t] ?? 'Areas';
    const n = params.f ? node(params.f) : params.e ? node(params.e) : null;
    const area = params.a && data.insights?.areas?.find((a) => a.id === params.a);
    const leaf = n?.name ?? area?.label;
    return {
      key: `insights:${params.t ?? 'areas'}:${params.f ?? params.e ?? params.a ?? ''}`,
      title: leaf ? `${leaf} (${tab.toLowerCase()})` : tab,
      section,
      crumbs: leaf ? [home, { label: tab, href: formatHash('insights', { t: params.t }) }, { label: leaf }] : [home, { label: tab }],
    };
  }
  if (view === 'system' && params.c) {
    const name = base(params.c);
    return { key: `system:${params.c}`, title: name, section, crumbs: [{ label: 'System', href: formatHash('system') }, { label: name }] };
  }
  return { key: view, title: section, section, crumbs: [{ label: section }] };
}

/* ---------------------------------------------------------------- In-app history */

/**
 * Tracks the browser's own history stack so the app can show enabled back/forward buttons.
 * `seen` is the list of hashes in order, `i` the current index. Call `visit(state, hash)` on every hashchange.
 * A hash equal to the previous or next entry is a back/forward step; anything else starts a new branch.
 */
export const startTrail = (hash) => ({ seen: [hash], i: 0 });

export function visit(t, hash) {
  if (t.seen[t.i] === hash) return t;
  if (t.i > 0 && t.seen[t.i - 1] === hash) return { ...t, i: t.i - 1 };
  if (t.i < t.seen.length - 1 && t.seen[t.i + 1] === hash) return { ...t, i: t.i + 1 };
  const seen = [...t.seen.slice(0, t.i + 1), hash].slice(-200);
  return { seen, i: seen.length - 1 };
}

/** A same-page refinement (filter, selection) replaces the current entry rather than adding one. */
export function replaceCurrent(t, hash) {
  const seen = t.seen.slice();
  seen[t.i] = hash;
  return { ...t, seen };
}

export const canBack = (t) => t.i > 0;
export const canForward = (t) => t.i < t.seen.length - 1;

/* ------------------------------------------------------------- Recent and pinned */

export const RECENT_MAX = 15;

/** Put a place at the top of the list; the same place is never listed twice. Entries: { key, title, section, href }. */
export function pushRecent(list, entry, max = RECENT_MAX) {
  if (list[0]?.key === entry.key) return [entry, ...list.slice(1)];
  return [entry, ...list.filter((e) => e.key !== entry.key)].slice(0, max);
}

export const isPinned = (pins, key) => pins.some((p) => p.key === key);
export const togglePin = (pins, entry) => (isPinned(pins, entry.key) ? pins.filter((p) => p.key !== entry.key) : [...pins, entry]);

/** Entries whose target no longer exists in a new scan are dropped on load, so a stale list never dead-ends. */
export function pruneStale(list, data) {
  const ids = new Set(data.graph.nodes.map((n) => n.id));
  const issues = new Set(data.findings.map((f) => f.id));
  return list.filter((e) => {
    const [kind, ...rest] = e.key.split(':');
    if (kind === 'issue') return issues.has(rest.join(':'));
    if (kind === 'code') return ids.has(`file:${rest.join(':')}`);
    if (kind === 'flows') return ids.has(rest.join(':'));
    if (kind === 'maps') return ids.has(rest.slice(1).join(':'));
    return true;
  });
}
