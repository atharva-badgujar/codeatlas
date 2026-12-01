import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { scanRepo } from '../../engine/src/index';
import { buildData } from '../src/data.js';
import { AgentsPage, FlowsPage, InsightsPage, IssuePage, IssuesPage, MapPage, MapsPage, Overview, ReviewEmpty, ReviewPage, SystemPage } from '../src/views.jsx';

const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const { graph, findings } = scanRepo(fixture);
const data = buildData(graph, findings, { root: fixture, project: fixture, warnings: [], scannedAt: '2026-10-28T10:00:00Z' });
const noop = () => undefined;
// React's server renderer separates adjacent text with <!-- --> markers; drop them so text reads as the user sees it.
const render = (el: React.ReactElement): string => renderToString(el).replace(/<!-- -->/g, '');
const page = { data, triage: {}, params: {}, setParams: noop, openLoc: noop, go: noop, copy: noop, onTriage: noop, env: { onPath: true } };
const cycle = findings.find((f) => f.kind === 'import-cycle' && f.certainty === 'certain')!;

describe('System and Flows pages (the landing experience)', () => {
  it('System: the whole project as clickable boxes, with a guide and the plain-language summary', () => {
    const html = render(React.createElement(SystemPage, page));
    expect(html).toContain('How it fits together');
    expect(html).toMatch(/\d+\s+parts?,\s+\d+\s+routes?\s+across\s+\d+\s+servers?/); // the app's plural() uses non-breaking spaces
    for (const id of ['container:client', 'container:server', 'container:py']) expect(html).toContain(`data-node="${id}"`);
    expect(html).toContain('How to read this');
    expect(html).toContain('href="#/flows"');
    expect(html).not.toContain('fixtures'); // sample data is not part of the architecture
  });

  it('System: selecting a box explains it and links to its routes and issues', () => {
    const html = render(React.createElement(SystemPage, { ...page, params: { sel: 'container:server' } }));
    expect(html).toContain('Server.');
    expect(html).toContain('Routes it answers');
    expect(html).toContain('href="#/flows?route=');
    expect(html).toContain('href="#/issues?q=is%3Aopen+file%3Aserver%2F"');
  });

  it('System: opening a container shows the parts inside it, and other containers collapsed', () => {
    const html = render(React.createElement(SystemPage, { ...page, params: { c: 'client' } }));
    expect(html).toContain('data-node="component:client/deferred"');
    expect(html).toContain('Whole system');
    expect(html).toContain('href="#/system"');
  });

  it('Flows: lists the routes and draws the selected one as numbered, clickable steps', () => {
    const html = render(React.createElement(FlowsPage, page));
    expect(html).toContain('Step by step');
    expect(html).toContain('GET /api/invoices'.split(' ')[1]);
    expect(html).toMatch(/class="verb v-get"/);
    expect(html).toContain('data-step="0"');
    expect(html).toContain('sends');
  });

  it('Flows: a chosen step shows the code that runs there', () => {
    const routes = html2routes();
    const html = render(React.createElement(FlowsPage, { ...page, params: { route: routes, step: '0' } }));
    expect(html).toContain('Open in Code');
    expect(html).toContain('stepcode');
  });

  it('Maps: draws the neighbours of the most connected function, and can switch to file imports', () => {
    const calls = render(React.createElement(MapsPage, page));
    expect(calls).toContain('Function calls');
    expect(calls).toContain('What calls it');
    expect(calls).toContain('data-node="fn:');
    const imports = render(React.createElement(MapsPage, { ...page, params: { m: 'imports' } }));
    expect(imports).toContain('data-node="file:');
    expect(imports).toContain('Imported by');
  });

  it('Maps: says so plainly when there is nothing to draw', () => {
    const bare = { ...data, graph: { ...data.graph, edges: [] }, index: { ...data.index, out: new Map(), inn: new Map() } };
    expect(render(React.createElement(MapsPage, { ...page, data: bare }))).toContain('No functions with links');
  });

  it('Flows: says so plainly when a project has no routes', () => {
    const bare = { ...data, graph: { ...data.graph, nodes: data.graph.nodes.filter((n) => n.kind !== 'route') } };
    expect(render(React.createElement(FlowsPage, { ...page, data: bare }))).toContain('No server routes found');
  });
});

/** The id of a route that a client calls, so its first step is an HTTP step with code. */
function html2routes(): string {
  const linked = graph.edges.find((e) => e.kind === 'http-calls' && e.to.startsWith('route:'))!;
  return linked.to;
}

describe('pages (fixtures/fullstack, server-rendered)', () => {
  it('Overview: health, issues by type with filter links, files, languages and the agent call-out', () => {
    const html = render(React.createElement(Overview, page));
    expect(html).toMatch(/\d+ issues? worth fixing/);
    expect(html).toContain('Open issues by type');
    expect(html).toContain('href="#/issues?q=is%3Aopen+kind%3Aimport-cycle"');
    expect(html).toContain('Files with the most open issues');
    expect(html).toContain('Connect an agent');
  });

  it('Issues: GitHub-style list, open by default, with severity and type labels', () => {
    const html = render(React.createElement(IssuesPage, page));
    expect(html).toContain('Circular import: jobs.py');
    expect(html).toContain('class="label major"');
    expect(html).toContain('>import-cycle<');
    expect(html).toMatch(/\d+ Open/);
    expect(html).toContain('href="#/issue?id=');
  });

  it('Issues: the query bar filters, and dismissed issues move to their own list', () => {
    const only = render(React.createElement(IssuesPage, { ...page, params: { q: 'is:open kind:unmatched-endpoint' } }));
    expect(only).toContain('No server route found for GET /api/ghost');
    expect(only).not.toContain('Circular import: jobs.py');
    const triage = { [cycle.id]: { state: 'dismissed', reason: 'false_positive', at: '' } };
    const open = render(React.createElement(IssuesPage, { ...page, triage }));
    expect(open).not.toContain('Circular import: jobs.py');
    const dismissed = render(React.createElement(IssuesPage, { ...page, triage, params: { q: 'is:dismissed' } }));
    expect(dismissed).toContain('Circular import: jobs.py');
    expect(dismissed).toContain('dismissed: False positive');
  });

  it('Issue page: state, evidence boxes, a fix prompt and triage controls', () => {
    const html = render(React.createElement(IssuePage, { ...page, params: { id: cycle.id } }));
    expect(html).toContain('state open');
    expect(html).toContain('flagged this');
    expect(html).toContain('Open in Code');
    expect(html).toContain('Fix it with an AI agent');
    expect(html).toContain('codeatlas_get_finding');
    expect(html).toContain('Dismiss issue');
    const dismissed = render(React.createElement(IssuePage, { ...page, params: { id: cycle.id }, triage: { [cycle.id]: { state: 'dismissed', reason: 'wont_fix', at: '' } } }));
    expect(dismissed).toContain('state dismissed');
    expect(dismissed).toContain('Reopen issue');
  });

  it('Folder map: a size strip and a table, with lines, files and issue density per folder', () => {
    const html = render(React.createElement(MapPage, page));
    expect(html).toContain('Width is lines of code');
    for (const dir of ['server/', 'py/', 'client/']) expect(html).toContain(`<span class="nm">${dir}</span>`);
    expect(html).toContain('Open issues per 1,000 lines');
    expect(html).toMatch(/class="strip-cell d[0-4]"/);
    const inside = render(React.createElement(MapPage, { ...page, params: { scope: 'server' } }));
    expect(inside).toContain('handlers.js');
    expect(inside).not.toContain('<span class="nm">py/</span>');
    // An issue that spans several files is counted once for the folder, so the top total equals the open issue count.
    const top = /([\d,]+)\u00a0open issues?/.exec(html)!;
    expect(Number(top[1])).toBe(findings.length);
  });

  it('Agents: setup for each client, using the project path, plus the tool list', () => {
    const html = render(React.createElement(AgentsPage, page));
    expect(html).toContain(`claude mcp add codeatlas -- codeatlas mcp ${fixture}`);
    expect(html).toContain('Codex');
    expect(html).toContain('OpenCode');
    expect(html).toContain('codeatlas_rescan');
    const noPath = render(React.createElement(AgentsPage, { ...page, env: { onPath: false, node: '/usr/bin/node', launcher: '/x/bin/codeatlas.mjs' } }));
    expect(noPath).toContain('/usr/bin/node /x/bin/codeatlas.mjs mcp');
    expect(noPath).toContain('npm link');
  });

  it('Review: empty state explains how to create one; a review reads like a PR conversation', () => {
    expect(render(React.createElement(ReviewEmpty, page))).toContain(`codeatlas review ${fixture} --open`);
    const review = {
      base: 'main', head: 'feature', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40),
      summary: { filesChanged: 2, functionsAdded: 1, functionsModified: 1, functionsRemoved: 0, routesAdded: 1, routesRemoved: 0, clientCallsAdded: 0, clientCallsRemoved: 0, newFindings: 1, resolvedFindings: 0 },
      files: [{ file: 'server/handlers.js', status: 'modified', functionsAdded: 1, functionsModified: 1, functionsRemoved: 0, newFindings: 1 }],
      functions: { added: [], modified: [], removed: [] }, routes: { added: [], removed: [] }, clientCalls: { added: [], removed: [] },
      newFindings: [findings[0]], resolvedFindings: [], impact: [],
      comments: [{ file: 'server/handlers.js', line: 13, severity: 'high', title: 'Call to removed function: buildInvoice', body: '`buildInvoice` was removed but is still called.', snippet: ['12: function createInvoice(req, res) {', '13:   const inv = buildInvoice(req.body);'] }],
    };
    const html = render(React.createElement(ReviewPage, { ...page, data: { ...data, review, reviewMarkdown: '# codeatlas review' } }));
    expect(html).toContain('This change touches 2 files.');
    expect(html).toContain('It adds 1 function and changes 1.');
    expect(html).toContain('Potential issue');
    expect(html).toContain('<code>buildInvoice</code>');
    expect(html).toContain('row target');
    expect(html).toContain('Copy as Markdown');
  });
});

describe('Insights page', () => {
  const dataFixture = fileURLToPath(new URL('../../../fixtures/data', import.meta.url));
  const scanned = scanRepo(dataFixture);
  const withData = buildData(scanned.graph, scanned.findings, { root: dataFixture, project: dataFixture, warnings: [] });
  withData.insights = {
    areas: [{ id: 'area:1', label: 'server: order, user', files: ['server/orders.js', 'server/models.js'], functions: 8, top: ['server/orders.js'] }],
    files: { 'server/orders.js': { churn: 40, fixes: 2, coverage: 0.5 } },
    history: { commits: 12 },
    coverage: { format: 'lcov', importedAt: '2026-01-01T00:00:00Z' },
    agentLog: [{ at: '2026-01-01T10:00:00Z', tool: 'codeatlas_read_symbol {"symbol":"report"}', tokens: 120, naive: 900, files: ['server/orders.js'] }],
  };
  const p = { ...page, data: withData };
  it('Areas: the clusters with their files', () => {
    const html = render(React.createElement(InsightsPage, { ...p, params: { t: 'areas', a: 'area:1' } }));
    expect(html).toContain('server: order, user');
    expect(html).toContain('orders.js');
  });
  it('Data: every table with who reads, writes and deletes it', () => {
    const html = render(React.createElement(InsightsPage, { ...p, params: { t: 'data' } }));
    for (const name of ['audit_log', 'invoices', 'payments', 'Product']) expect(html).toContain(name);
    expect(html).toContain('name built at run time');
  });
  it('Hotspots: risk from complexity, churn and coverage', () => {
    const html = render(React.createElement(InsightsPage, { ...p, params: { t: 'hotspots' } }));
    expect(html).toContain('git history: 12 commits');
    expect(html).toContain('50%');
  });
  it('Agent activity: answers and their cost against reading files', () => {
    const html = render(React.createElement(InsightsPage, { ...p, params: { t: 'agent' } }));
    expect(html).toContain('~120 tokens, against ~900');
  });
  it('says plainly when insights could not be loaded', () => {
    expect(render(React.createElement(InsightsPage, { ...page, params: { t: 'areas' } }))).toContain('Insights are not available');
  });
});
