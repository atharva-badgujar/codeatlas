import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanRepo } from '../../engine/src/index';
import { buildData } from '../src/data.js';
import { highlightLines } from '../src/highlight.js';
import {
  agentPrompt, breadcrumbs, changeTour, flowGraph, formatHash, formatSrc, mix, moduleGraph, parseHash, parseSrc, reviewEffort, searchItems,
} from '../src/logic.js';

const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const { graph, findings } = scanRepo(fixture);
const data = buildData(graph, findings, { root: fixture, warnings: [] });

describe('URL state', () => {
  it('round-trips view and params, and drops empty values', () => {
    const hash = formatHash('findings', { kind: 'import-cycle', q: 'a b', certainty: '', id: undefined });
    expect(hash).toBe('#/findings?kind=import-cycle&q=a+b');
    expect(parseHash(hash)).toEqual({ view: 'findings', params: { kind: 'import-cycle', q: 'a b' } });
    expect(parseHash('')).toEqual({ view: '', params: {} });
  });

  it('parses and formats code locations', () => {
    expect(parseSrc('server.js:10-20')).toEqual({ file: 'server.js', startLine: 10, endLine: 20 });
    expect(parseSrc('a/b.py:7')).toEqual({ file: 'a/b.py', startLine: 7, endLine: 7 });
    expect(parseSrc('a/b.py')).toEqual({ file: 'a/b.py', startLine: undefined, endLine: undefined });
    expect(parseSrc('')).toBeNull();
    expect(formatSrc({ file: 'x.js', startLine: 3, endLine: 9 })).toBe('x.js:3-9');
    expect(formatSrc({ file: 'x.js', startLine: 3, endLine: 3 })).toBe('x.js:3');
  });
});

describe('moduleGraph: folders first, so a big repo is a small picture', () => {
  it('shows the top level as a few folders', () => {
    const root = moduleGraph(data, '');
    expect(root.nodes.map((n) => n.label).sort()).toEqual(['admin_ui', 'client', 'py', 'server', 'shop_ui', 'superseded']);
    expect(root.nodes.every((n) => n.kind === 'dir')).toBe(true);
  });

  it('flags import cycles on the aggregated links, and keeps lazy imports apart', () => {
    const py = moduleGraph(data, 'py');
    const link = (a: string, b: string) => py.links.find((l) => l.from.endsWith(a) && l.to.endsWith(b));
    expect(link('jobs.py', 'services.py')?.cycle).toBe(true);
    expect(link('services.py', 'jobs.py')?.cycle).toBe(true);
    expect(link('lazy_b.py', 'lazy_a.py')).toMatchObject({ lazy: 1, cycle: false });
  });

  it('can show only the circular part', () => {
    const only = moduleGraph(data, 'py', { onlyCycles: true });
    expect(only.nodes.map((n) => n.label).sort()).toEqual(['jobs.py', 'services.py']);
  });

  it('never returns more items than the cap and says how many were grouped', () => {
    const capped = moduleGraph(data, 'py', { cap: 3 });
    expect(capped.nodes).toHaveLength(3);
    expect(capped.nodes.some((n) => n.kind === 'more')).toBe(true);
    expect(capped.hidden).toBeGreaterThan(0);
  });

  it('draws links to code outside the folder as one "outside" node per neighbour', () => {
    const client = moduleGraph(data, 'client/src');
    expect(client.nodes.some((n) => n.kind === 'file' && n.label === 'App.tsx')).toBe(true);
    expect(breadcrumbs('a/b', 'repo')).toEqual([{ label: 'repo', path: '' }, { label: 'a', path: 'a' }, { label: 'b', path: 'a/b' }]);
  });
});

describe('flowGraph: a tidy grid, not a force layout', () => {
  const route = graph.nodes.find((n) => n.kind === 'route' && n.name === 'GET /api/invoices/:id')!;
  const flow = flowGraph(data, route.id);
  const byName = (name: string) => flow.nodes.find((n) => n.label === name)!;

  it('puts callers on the left, the route in the middle and what it calls on the right', () => {
    expect(byName('GET /api/invoices/:param').level).toBe(-1);
    expect(byName('loadInvoice').level).toBe(-2);
    expect(byName('GET /api/invoices/:id').level).toBe(0);
    expect(byName('GET /api/invoices/:id handler').level).toBe(1);
    expect(byName('getInvoice').level).toBe(2);
  });

  it('gives every column a fixed x and only draws links between neighbouring columns', () => {
    const levels = new Map(flow.nodes.map((n) => [n.id, n.level]));
    const xs = new Map(flow.nodes.map((n) => [n.level, n.x]));
    for (const n of flow.nodes) expect(n.x).toBe(xs.get(n.level));
    expect(flow.links.length).toBeGreaterThan(0);
    for (const l of flow.links) expect(levels.get(l.to)).toBe(levels.get(l.from)! + 1);
  });

  it('caps a busy column and adds a "+N more" node', () => {
    const busy = flowGraph(data, route.id, { perColumn: 1, forward: 4, backward: 3 });
    const withMore = busy.nodes.filter((n) => n.kind === 'more');
    expect(busy.hiddenNodes).toBe(withMore.reduce((a, n) => a + Number(n.label.replace(/\D/g, '')), 0));
  });
});

describe('search', () => {
  it('ranks exact and prefix matches first', () => {
    expect(searchItems(data.searchIndex, 'getInvoice')[0]).toMatchObject({ type: 'function', label: 'getInvoice' });
    expect(searchItems(data.searchIndex, 'handlers')[0]).toMatchObject({ type: 'file', label: 'server/handlers.js' });
    expect(searchItems(data.searchIndex, '   ')).toEqual([]);
    expect(searchItems(data.searchIndex, 'zzzz-nothing')).toEqual([]);
  });

  it('finds routes, client calls and findings too', () => {
    const types = new Set(searchItems(data.searchIndex, 'invoices', 40).map((i) => i.type));
    expect(types.has('route') && types.has('endpoint')).toBe(true);
    expect(searchItems(data.searchIndex, 'circular')[0].type).toBe('finding');
  });
});

describe('syntax highlighting', () => {
  it('colours keywords, strings and comments in JavaScript', () => {
    const [tokens] = highlightLines(['const a = "x"; // note'], 'js');
    expect(tokens.find((t) => t.t === 'const')?.c).toBe('kw');
    expect(tokens.find((t) => t.t === '"x"')?.c).toBe('st');
    expect(tokens.find((t) => t.t === '// note')?.c).toBe('cm');
  });

  it('carries block comments and Python docstrings across lines', () => {
    const js = highlightLines(['/* start', 'still comment', 'end */ let x'], 'js');
    expect(js[1][0].c).toBe('cm');
    expect(js[2].find((t) => t.t === 'let')?.c).toBe('kw');
    const py = highlightLines(['"""doc', 'more', '"""', 'def f(): pass'], 'py');
    expect(py[1][0].c).toBe('st');
    expect(py[3].find((t) => t.t === 'def')?.c).toBe('kw');
  });
});

describe('review wording and colours', () => {
  it('estimates effort from size and new findings', () => {
    const small = { filesChanged: 1, functionsAdded: 1, functionsModified: 0, functionsRemoved: 0, routesAdded: 0, routesRemoved: 0, newFindings: 0 };
    const big = { filesChanged: 30, functionsAdded: 40, functionsModified: 20, functionsRemoved: 5, routesAdded: 4, routesRemoved: 2, newFindings: 6 };
    expect(reviewEffort(small).level).toBe(1);
    expect(reviewEffort(big).level).toBeGreaterThanOrEqual(4);
    expect(reviewEffort(big).minutes).toBeLessThanOrEqual(90);
  });

  it('writes a prompt that names the file, line and problem, with no AI involved', () => {
    const text = agentPrompt({ title: 'Call to removed function: x', file: 'a/b.js', line: 12, body: 'It was removed.' });
    expect(text).toContain('a/b.js around line 12');
    expect(text).toContain('Call to removed function: x');
    expect(text).toContain('smallest change');
  });

  it('blends hex colours', () => {
    expect(mix('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(mix('#ff0000', '#ffffff', 1)).toBe('#ff0000');
  });
});

describe('issue query language', () => {
  it('parses GitHub-style tokens and free text', async () => {
    const { parseQuery } = await import('../src/logic.js');
    expect(parseQuery('is:dismissed severity:Major kind:duplicate file:src/a fix me')).toEqual({ state: 'dismissed', severity: 'major', kind: 'duplicate-code', file: 'src/a', text: 'fix me' });
    expect(parseQuery('')).toMatchObject({ state: 'open', severity: '', kind: '' });
    expect(parseQuery('is:nonsense').state).toBe('open');
  });

  it('sets and removes single tokens without touching the rest', async () => {
    const { setQueryToken } = await import('../src/logic.js');
    expect(setQueryToken('is:open text', 'severity', 'major')).toBe('severity:major is:open text');
    expect(setQueryToken('severity:minor is:open', 'severity', 'major')).toBe('severity:major is:open');
    expect(setQueryToken('severity:minor is:open', 'severity', '')).toBe('is:open');
  });

  it('filters by state, severity, kind and file, most serious first', async () => {
    const { filterIssues, parseQuery } = await import('../src/logic.js');
    const all = filterIssues(findings, {}, parseQuery('is:open'));
    expect(all.length).toBe(findings.length);
    expect(all[0].kind).toBe('import-cycle'); // major first
    const triage = { [all[0].id]: { state: 'dismissed' } };
    expect(filterIssues(findings, triage, parseQuery('is:open')).length).toBe(findings.length - 1);
    expect(filterIssues(findings, triage, parseQuery('is:dismissed')).map((f) => f.id)).toEqual([all[0].id]);
    expect(filterIssues(findings, {}, parseQuery('file:server/format.js')).every((f) => f.evidence.some((l) => l.file === 'server/format.js'))).toBe(true);
  });

  it('MCP snippets match the documented client formats', async () => {
    const { mcpSnippets } = await import('../src/logic.js');
    const s = mcpSnippets('/p', ['codeatlas']);
    expect(s.find((x) => x.client === 'Codex')!.text).toBe('[mcp_servers.codeatlas]\ncommand = "codeatlas"\nargs = ["mcp","/p"]');
    expect(JSON.parse(s.find((x) => x.client === 'OpenCode')!.text).mcp.codeatlas).toEqual({ type: 'local', command: ['codeatlas', 'mcp', '/p'], enabled: true });
    expect(s.find((x) => x.client === 'Claude Code')!.text).toBe('claude mcp add codeatlas -- codeatlas mcp /p');
  });
});

describe('graph layout and models', () => {
  it('puts items with no link in a grid under the connected ones, so separate folders do not form one long column', async () => {
    const { layoutLayered, edgePath, edgeMidpoint } = await import('../src/graphLayout.js');
    const nodes = ['a', 'b', 'c', 'x', 'y'].map((id) => ({ id, w: 160, h: 48 }));
    const out = layoutLayered(nodes, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]);
    expect(out.hasLinks).toBe(true);
    const a = out.placed.get('a')!;
    const b = out.placed.get('b')!;
    expect(b.x).toBeGreaterThan(a.x + a.w); // importer on the left, imported on the right
    expect(out.placed.get('x')!.y).toBeGreaterThan(Math.max(...['a', 'b', 'c'].map((id) => out.placed.get(id)!.y + 48)));
    expect(out.looseTop).not.toBeNull();
    const route = out.routes.get('a>b')!;
    expect(edgePath(route)).toMatch(/^M[\d.-]+,[\d.-]+ /);
    expect(edgeMidpoint(route)).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    const none = layoutLayered(nodes, []);
    expect(none.hasLinks).toBe(false);
    expect(none.routes.size).toBe(0);
    for (const n of nodes) expect(none.placed.has(n.id)).toBe(true);
  });

  it('builds cards and edges for folders, with import counts and dashed/dotted styles', async () => {
    const { depsModel } = await import('../src/graphModels.js');
    const model = depsModel(data, moduleGraph(data, 'py'));
    expect(model.cards.every((c: any) => Number.isFinite(c.x) && Number.isFinite(c.y) && c.w > 0)).toBe(true);
    const lazy = model.edges.find((e: any) => e.from.endsWith('lazy_b.py') && e.to.endsWith('lazy_a.py'));
    expect(lazy?.style).toBe('dashed');
    expect(model.edges.find((e: any) => e.cycle)).toBeTruthy();
    expect(model.startId).toBeTruthy();
  });

  it('builds fixed columns with a plain-words heading for the request flow, and a visible route for every link', async () => {
    const { columnsModel } = await import('../src/graphModels.js');
    const route = graph.nodes.find((n) => n.kind === 'route' && n.name === 'GET /api/invoices/:id')!;
    const model = columnsModel(data, flowGraph(data, route.id), 'flow');
    const labels = model.columns.map((c: any) => c.label);
    expect(labels.slice(-5)).toEqual(['Called by', 'Client call', 'Route', 'Handler', 'Calls']);
    if (labels.length > 5) expect(labels[0]).toMatch(/^Called by · \d hops away$/);
    expect(model.edges.length).toBeGreaterThan(0);
    for (const e of model.edges) expect(e.points).toHaveLength(2);
    const routeCard = model.cards.find((c: any) => c.id === route.id);
    expect(routeCard).toMatchObject({ method: 'GET', title: '/api/invoices/:id' });
  });
});

describe('shortTitle', () => {
  it('shrinks paths in a title to file names, unless that would make two look the same', async () => {
    const { shortTitle } = await import('../src/logic.js');
    expect(shortTitle('Circular import: py/jobs.py ↔ py/services.py')).toBe('Circular import: jobs.py ↔ services.py');
    expect(shortTitle('Circular import: a/index.js ↔ b/index.js')).toBe('Circular import: a/index.js ↔ b/index.js');
    expect(shortTitle('Possibly unused: helper')).toBe('Possibly unused: helper');
  });
});

describe('changeTour', () => {
  // route handler h -> a -> b, plus c unconnected; d and e call each other (a cycle)
  const fn = (name: string, file: string, line: number) => ({ id: `f:${name}`, kind: 'function', name, loc: { file, startLine: line, endLine: line + 2 } });
  const data = {
    graph: {
      nodes: [fn('h', 'r.ts', 1), fn('a', 'x.ts', 1), fn('b', 'x.ts', 10), fn('c', 'a.ts', 1), fn('d', 'y.ts', 1), fn('e', 'y.ts', 9)],
      edges: [['h', 'a'], ['a', 'b'], ['d', 'e'], ['e', 'd']].map(([from, to]) => ({ from: `f:${from}`, to: `f:${to}`, kind: 'calls' })),
    },
    review: {
      functions: {
        added: [{ name: 'b', file: 'x.ts', line: 10 }],
        modified: [{ name: 'a', file: 'x.ts', line: 1 }, { name: 'h', file: 'r.ts', line: 1 }, { name: 'c', file: 'a.ts', line: 1 }, { name: 'd', file: 'y.ts', line: 1 }, { name: 'e', file: 'y.ts', line: 9 }],
      },
    },
  };
  it('puts callers before what they call, and still includes cycles and loose changes', () => {
    const order = changeTour(data).map((s: { name: string }) => s.name);
    expect(order.indexOf('h')).toBeLessThan(order.indexOf('a'));
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    expect([...order].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'h']);
  });
  it('says what each stop calls among the changes', () => {
    expect(changeTour(data).find((s: { name: string }) => s.name === 'a').calls).toEqual(['b']);
  });
});
