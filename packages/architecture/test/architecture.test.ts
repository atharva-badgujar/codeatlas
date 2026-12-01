import { describe, expect, it } from 'vitest';
import {
  endpointId,
  fileId,
  functionId,
  memorySource,
  routeId,
  type EdgeKind,
  type Graph,
  type GraphEdge,
  type GraphNode,
} from '@codeatlas/core';
import {
  componentsDiagram,
  containersDiagram,
  deriveArchitecture,
  flowDiagram,
  listRoutes,
  locate,
  renderMarkdown,
  renderMermaid,
  renderSvg,
} from '../src/index';

// A small project: a client that calls a server route, a server that uses PostgreSQL, one external API,
// an import loop inside the server, and a test file that must not count.
const file = (name: string): GraphNode => ({ id: fileId(name), kind: 'file', name, language: 'ts' });
const fn = (f: string, name: string, line: number, meta: GraphNode['meta'] = {}): GraphNode => ({
  id: functionId(f, name, line), kind: 'function', name, language: 'ts', loc: { file: f, startLine: line, endLine: line + 2 }, meta,
});
const route = (f: string, line: number, method: string, p: string): GraphNode => ({
  id: routeId(f, line, method, p), kind: 'route', name: `${method} ${p}`, language: 'ts', loc: { file: f, startLine: line, endLine: line }, meta: { method, path: p },
});
const endpoint = (f: string, line: number, method: string, p: string, meta: GraphNode['meta'] = {}): GraphNode => ({
  id: endpointId(f, line, method, p), kind: 'endpoint', name: `${method} ${p}`, language: 'ts', loc: { file: f, startLine: line, endLine: line }, meta: { method, path: p, ...meta },
});
const edge = (from: GraphNode, to: GraphNode, kind: EdgeKind, label?: string): GraphEdge => ({
  from: from.id, to: to.id, kind, confidence: 'exact', ...(label ? { label } : {}),
});

const api = file('client/src/api.ts');
const apiTest = file('client/src/api.test.ts');
const routesFile = file('server/routes/items.ts');
const storeFile = file('server/db/store.ts');
const loadItems = fn('client/src/api.ts', 'loadItems', 3);
const itemsRoute = route('server/routes/items.ts', 5, 'GET', '/api/items');
const listItems = fn('server/routes/items.ts', 'listItems', 10);
const queryAll = fn('server/db/store.ts', 'queryAll', 4);
const getEndpoint = endpoint('client/src/api.ts', 4, 'GET', '/api/items');
const payEndpoint = endpoint('client/src/api.ts', 8, 'POST', '/v1/charges', { external: true, host: 'api.stripe.com' });
const testFn = fn('client/src/api.test.ts', 'itLoads', 1);

const graph: Graph = {
  version: 1,
  root: '/work/shop',
  nodes: [api, apiTest, routesFile, storeFile, loadItems, itemsRoute, listItems, queryAll, getEndpoint, payEndpoint, testFn],
  edges: [
    edge(loadItems, getEndpoint, 'http-calls'),
    { ...edge(getEndpoint, itemsRoute, 'http-calls'), confidence: 'inferred' },
    edge(loadItems, payEndpoint, 'http-calls'),
    edge(itemsRoute, listItems, 'handles', 'handler'),
    edge(listItems, queryAll, 'calls'),
    edge(routesFile, storeFile, 'imports'),
    edge(storeFile, routesFile, 'imports'),
    edge(apiTest, api, 'imports'),
  ],
};
const source = memorySource({ 'server/package.json': JSON.stringify({ dependencies: { pg: '^8', express: '^4' }, devDependencies: { mongodb: '^6' } }) });
const arch = deriveArchitecture(graph, [], source);

describe('locate', () => {
  it('puts a file into a container and a component from its path', () => {
    expect(locate('server/app.js')).toEqual({ container: 'server', component: '(root)' });
    expect(locate('client/src/api.ts')).toEqual({ container: 'client', component: '(root)' });
    expect(locate('client/src/ui/Button.tsx')).toEqual({ container: 'client', component: 'ui' });
    expect(locate('packages/web/src/ui/Button.tsx')).toEqual({ container: 'packages/web', component: 'ui' });
    expect(locate('src/billing/invoice.ts')).toEqual({ container: '.', component: 'billing' });
    expect(locate('index.ts')).toEqual({ container: '.', component: '(root)' });
  });
});

describe('deriveArchitecture', () => {
  it('finds the containers, classifies them, and leaves test code out', () => {
    expect(arch.name).toBe('shop');
    expect(arch.containers.map((c) => [c.name, c.kind, c.files])).toEqual([
      ['client', 'client', 1],
      ['server', 'backend', 2],
    ]);
    expect(arch.containers[1].components.map((c) => c.name)).toEqual(['db', 'routes']);
  });

  it('draws an HTTP relation from the calling container to the serving one', () => {
    const http = arch.relations.find((r) => r.kind === 'http' && r.to === 'container:server');
    expect(http).toMatchObject({ from: 'container:client', count: 1, examples: ['GET /api/items'] });
  });

  it('reads datastores from declared dependencies only, not dev dependencies', () => {
    expect(arch.externals.map((x) => [x.name, x.kind, x.evidence])).toEqual([
      ['PostgreSQL', 'datastore', 'declared in server/package.json'],
      ['api.stripe.com', 'external-api', 'client/src/api.ts:8'],
    ]);
    expect(arch.relations.some((r) => r.kind === 'uses' && r.from === 'container:server')).toBe(true);
  });

  it('records calls to another host as a relation to an external API', () => {
    expect(arch.relations.find((r) => r.to === 'external:external-api:api.stripe.com')).toMatchObject({ from: 'container:client', kind: 'http' });
  });

  it('marks components that import each other in a loop', () => {
    const loop = arch.componentRelations.filter((r) => r.kind === 'imports');
    expect(loop).toHaveLength(2);
    expect(loop.every((r) => r.cycle)).toBe(true);
  });

  it('counts a finding once per container and component it touches', () => {
    const withFinding = deriveArchitecture(
      graph,
      [{ id: 'f1', kind: 'import-cycle', certainty: 'certain', title: 't', detail: 'd', nodeIds: [], evidence: [
        { file: 'server/routes/items.ts', startLine: 1, endLine: 1 }, { file: 'server/db/store.ts', startLine: 1, endLine: 1 },
      ] }],
      source,
    );
    const server = withFinding.containers.find((c) => c.name === 'server')!;
    expect(server.findings).toBe(1);
    expect(server.components.map((c) => c.findings)).toEqual([1, 1]);
    expect(withFinding.containers.find((c) => c.name === 'client')!.findings).toBe(0);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(deriveArchitecture(graph, [], source))).toBe(JSON.stringify(arch));
  });
});

describe('diagrams', () => {
  it('shows containers with the datastore and external API they use', () => {
    const d = containersDiagram(arch);
    expect(d.type === 'graph' && d.nodes.map((n) => n.title)).toEqual(['client', 'server', 'PostgreSQL', 'api.stripe.com']);
    expect(d.type === 'graph' && d.edges.map((e) => [e.from, e.to, e.label])).toContainEqual(['container:client', 'container:server', 'GET /api/items']);
  });

  it('shows the components of one container, with other containers collapsed to one node', () => {
    const d = componentsDiagram(arch, 'container:server')!;
    expect(d.type === 'graph' && d.nodes.map((n) => [n.title, n.kind])).toEqual([['db', 'component'], ['routes', 'component'], ['client', 'outside']]);
    expect(d.type === 'graph' && d.edges.filter((e) => e.warn)).toHaveLength(2);
    expect(componentsDiagram(arch, 'container:nope')).toBeUndefined();
  });

  it('draws a request flow from caller to handler to what the handler calls', () => {
    const [{ id }] = listRoutes(graph);
    const d = flowDiagram(graph, id, { name: 'shop' })!;
    expect(d.type).toBe('sequence');
    if (d.type !== 'sequence') return;
    expect(d.participants.map((p) => p.title)).toEqual(['client', 'server / routes', 'server / db']);
    expect(d.steps.map((s) => [s.label, s.kind])).toEqual([
      ['GET /api/items', 'http'],
      ['listItems()', 'call'],
      ['queryAll()', 'call'],
    ]);
  });

  it('starts a flow from an unnamed caller when nothing in the project calls the route', () => {
    const lonely: Graph = { ...graph, edges: graph.edges.filter((e) => e.kind !== 'http-calls') };
    const d = flowDiagram(lonely, listRoutes(lonely)[0].id, { name: 'shop' })!;
    expect(d.type === 'sequence' && d.participants[0].title).toBe('Caller');
  });
});

describe('renderers', () => {
  const containers = containersDiagram(arch);
  const components = componentsDiagram(arch, 'container:server')!;
  const flow = flowDiagram(graph, listRoutes(graph)[0].id, { name: 'shop' })!;

  it('writes Mermaid that GitHub can render', () => {
    const text = renderMermaid(containers);
    expect(text.startsWith('flowchart LR')).toBe(true);
    expect(text).toContain('[("<b>PostgreSQL</b>'); // datastores are cylinders
    const seq = renderMermaid(flow);
    expect(seq.startsWith('sequenceDiagram')).toBe(true);
    expect(seq).toContain('p0->>p1: GET /api/items');
    expect(renderMermaid(components)).toContain('linkStyle'); // the import loop is red
  });

  it('keeps awkward text from breaking Mermaid or SVG', () => {
    const d = { type: 'graph' as const, title: 'a<b>&"c"', nodes: [{ id: 'x', title: 'say "hi"; #1 <script>', kind: 'container' as const }], edges: [] };
    expect(renderMermaid(d)).not.toMatch(/say "hi"/);
    const svg = renderSvg(d);
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;script&gt;');
  });

  it('writes a complete SVG for every diagram type, with no broken numbers', () => {
    for (const d of [containers, components, flow]) {
      const svg = renderSvg(d);
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);
      expect(svg).toMatch(/viewBox="0 0 [\d.]+ [\d.]+"/);
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
    }
    expect(renderSvg(containers)).toContain('PostgreSQL');
  });

  it('is deterministic, and can be forced to one colour theme', () => {
    expect(renderSvg(containers)).toBe(renderSvg(containers));
    expect(renderSvg(containers)).toContain('prefers-color-scheme: dark');
    expect(renderSvg(containers, { theme: 'light' })).not.toContain('prefers-color-scheme');
  });

  it('can leave out its own title, and inherit colours from the page that embeds it', () => {
    expect(renderSvg(containers)).toContain('<text class="title"');
    const embedded = renderSvg(containers, { title: false, theme: 'inherit' });
    expect(embedded).not.toContain('<text class="title"');
    expect(embedded).not.toContain('--ca-bg:'); // the page defines the colours
    expect(embedded).toContain('var(--ca-card)');
    expect(embedded).toContain('data-node="container:client"'); // boxes stay clickable
    expect(renderSvg(flow, { title: false })).toContain('data-step="0"');
  });

  it('calls the unnamed top-level folder of a container "(top level)"', () => {
    const titles = (d: ReturnType<typeof componentsDiagram>) => (d && d.type === 'graph' ? d.nodes.map((n) => n.title) : []);
    expect(titles(componentsDiagram(deriveArchitecture({ ...graph, nodes: [...graph.nodes, file('server/app.ts')] }, [], source), 'container:server'))).toContain('(top level)');
  });

  it('renders an empty view without failing', () => {
    expect(renderSvg({ type: 'graph', title: 'empty', nodes: [], edges: [] })).toContain('Nothing to show');
    expect(renderSvg({ type: 'sequence', title: 'empty', participants: [], steps: [] })).toContain('Nothing to show');
  });

  it('writes an architecture document', () => {
    const md = renderMarkdown(arch, graph);
    expect(md).toContain('# shop: architecture');
    expect(md).toContain('```mermaid');
    expect(md).toContain('| `server` | backend |');
    expect(md).toContain('declared in server/package.json');
    expect(md).toContain('## Request flows');
  });
});
