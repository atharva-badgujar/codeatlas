import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { fsSource, scanRepo } from '@codeatlas/engine';
import { memorySource, type Graph } from '@codeatlas/core';
import { apiSurface, contextPack, entryPoints, estimateTokens, impact, makeCtx, outline, projectCommands, readSymbol, repoMap, runBatch, runTests, signatureChanges, signatureOf, testsFor, tracePath, usages, words } from '../src/index';

const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
const scan = scanRepo(fixture);
const ctx = makeCtx(scan.graph, fsSource(fixture));

describe('signatures', () => {
  const files = {
    'a.ts': 'export async function load(\n  id: string,\n  opts?: Options,\n): Promise<Doc> {\n  return get(id);\n}\n',
    'b.py': 'def parse(text: str,\n          strict=False) -> Doc:\n    return Doc(text)\n',
    'c.ts': 'export const pick = (a: number) => a + 1;\n',
    'd.ts': 'function walk(ctx: Ctx, id: string): Array<{ node: Node; edge: Edge }> {\n  return [];\n}\n',
  };
  const graph: Graph = {
    version: 1, root: '/x', edges: [],
    nodes: [
      { id: 'f1', kind: 'function', name: 'load', language: 'ts', loc: { file: 'a.ts', startLine: 1, endLine: 6 } },
      { id: 'f2', kind: 'function', name: 'parse', language: 'py', loc: { file: 'b.py', startLine: 1, endLine: 3 } },
      { id: 'f3', kind: 'function', name: 'pick', language: 'ts', loc: { file: 'c.ts', startLine: 1, endLine: 1 } },
      { id: 'f4', kind: 'function', name: 'walk', language: 'ts', loc: { file: 'd.ts', startLine: 1, endLine: 3 } },
    ],
  };
  const c = makeCtx(graph, memorySource(files));
  it('reads the declaration without the body, across lines', () => {
    expect(signatureOf(c, graph.nodes[0])).toBe('async function load( id: string, opts?: Options, ): Promise<Doc>');
    expect(signatureOf(c, graph.nodes[1])).toBe('def parse(text: str, strict=False) -> Doc');
    expect(signatureOf(c, graph.nodes[2])).toBe('const pick = (a: number)');
    expect(signatureOf(c, graph.nodes[3])).toBe('function walk(ctx: Ctx, id: string): Array<{ node: Node; edge: Edge }>');
  });
});

describe('repoMap', () => {
  it('stays inside its budget and puts the most used code first', () => {
    for (const budget of [300, 700, 1500]) {
      const a = repoMap(ctx, { budget });
      expect(a.tokens).toBeLessThanOrEqual(budget + 40); // the footer is counted on top of the body
    }
    const map = repoMap(ctx, { budget: 700 }).text;
    expect(map.indexOf('server/handlers.js')).toBeLessThan(map.indexOf('py/jobs.py'));
  });
  it('centres on a focus', () => {
    const map = repoMap(ctx, { budget: 500, focus: 'py' }).text;
    expect(map.split('\n')[1]).toMatch(/^py\//);
    expect(map).toContain('centred on py');
  });
  it('is deterministic', () => {
    expect(repoMap(ctx, { budget: 800 }).text).toBe(repoMap(ctx, { budget: 800 }).text);
  });
});

describe('outline and readSymbol', () => {
  it('lists a file without its bodies', () => {
    const a = outline(ctx, 'server/handlers.js');
    expect(a.text).toContain('function getInvoice(id)');
    expect(a.text).not.toContain('invoices.find');
  });
  it('says so for a path that is not scanned', () => {
    expect(outline(ctx, 'nope.js').text).toContain('No scanned file');
  });
  it('shows one function numbered, with callees and callers', () => {
    const a = readSymbol(ctx, 'createInvoice');
    expect(a.text).toContain('11 | function createInvoice(req, res) {');
    expect(a.text).not.toContain('function getInvoice');
    expect(a.text).toContain('Calls:');
    expect(a.text).toContain('Called by');
  });
  it('can show part of a function, or only its code', () => {
    expect(readSymbol(ctx, 'createInvoice', { lines: [12, 13], bare: true }).text).not.toContain('11 |');
    expect(readSymbol(ctx, 'createInvoice', { bare: true }).text).not.toContain('Called by');
  });
  it('asks which one when a name is ambiguous, and accepts file:name', () => {
    const many = readSymbol(ctx, 'badge');
    expect(many.text).toMatch(/matches \d+ places|function /);
    expect(readSymbol(ctx, 'server/handlers.js:getInvoice').text).toContain('function getInvoice');
  });
  it('cuts a long function and says how to read the rest', () => {
    const a = readSymbol(ctx, 'createInvoice', { maxLines: 2 });
    expect(a.text).toContain('more lines');
  });
  it('is cheaper than reading the file, and says by how much', () => {
    const a = readSymbol(ctx, 'getInvoice');
    expect(a.naive).toBeGreaterThan(a.tokens);
    expect(a.text).toMatch(/Reading the \d+ files/);
  });
});

describe('task context', () => {
  it('splits names and drops filler words', () => {
    expect(words('add retry to the paymentWebhook handler')).toEqual(['retry', 'payment', 'webhook', 'handler']);
  });
  it('picks entry points by shared words, and says why', () => {
    const e = entryPoints(ctx, 'fix invoice creation');
    expect(e[0].node.name).toMatch(/Invoice/);
    expect(e[0].matched).toContain('invoice');
  });
  it('fits a budget, giving code to the first entry point', () => {
    const big = contextPack(ctx, { task: 'invoice', budget: 4000 });
    const small = contextPack(ctx, { task: 'invoice', budget: 100 });
    expect(small.tokens).toBeLessThan(big.tokens);
    expect(small.text).toContain('code left out to fit the budget');
    expect(big.text).toMatch(/11 \| function createInvoice/);
    expect(big.text).toContain('Entry points guessed');
  });
  it('says plainly when nothing matches', () => {
    expect(contextPack(ctx, { task: 'zzzxqv' }).text).toContain('No function or file name shares words');
    expect(contextPack(ctx, { symbols: ['nothing_here'] }).text).toContain('Not found: nothing_here');
  });
});

describe('trace and impact', () => {
  it('finds the chain between two functions', () => {
    const a = tracePath(ctx, 'createInvoice', 'buildInvoice');
    expect(a.text).toContain('1 step');
    expect(a.text).toContain('→ buildInvoice');
  });
  it('says when there is none, and when the opposite way exists', () => {
    expect(tracePath(ctx, 'buildInvoice', 'createInvoice').text).toMatch(/No call path from buildInvoice to createInvoice.*createInvoice reaches buildInvoice/);
  });
  it('lists what a change reaches, and when nothing does', () => {
    const a = impact(ctx, 'buildInvoice');
    expect(a.text).toContain('createInvoice');
    expect(a.text).toMatch(/Reaches \d+ function/);
    expect(impact(ctx, 'unused_py').text).toContain('No calls to it were found');
  });
});

describe('estimateTokens', () => {
  it('is a stable rough count', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(360))).toBe(100);
  });
});

describe('usages', () => {
  it('lists call sites with the line of code, module-level uses included', () => {
    const a = usages(ctx, 'getInvoice');
    expect(a.text).toContain('Uses of getInvoice');
    expect(a.text).toContain('server/app.js:9');
    expect(a.text).toContain('res.json(getInvoice(req.params.id))');
  });
  it('lists the importers of a file', () => {
    const a = usages(ctx, 'server/handlers.js');
    expect(a.text).toContain('Importers of');
    expect(a.text).toContain('server/app.js');
  });
  it('does not claim a function is unused when none are found', () => {
    expect(usages(ctx, 'unused_py').text).toContain('search the text');
  });
});

describe('apiSurface', () => {
  it('lists routes with the client calls that reach them, and calls without a route', () => {
    const a = apiSurface(ctx);
    expect(a.text).toContain('GET /api/invoices/:id  server/app.js:8-10  ←1');
    expect(a.text).toContain('with no matching route: GET /api/ghost');
  });
  it('shows both sides of one route', () => {
    const a = apiSurface(ctx, 'GET /api/invoices/:id');
    expect(a.text).toContain('calls getInvoice');
    expect(a.text).toContain('Client calls (1)');
    expect(a.text).toContain('client/src/api.ts:3');
  });
  it('says plainly when no route matches', () => {
    expect(apiSurface(ctx, '/nope').text).toContain('No route matches');
  });
});

describe('tests and commands', () => {
  const files = {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run', build: 'tsc', lint: 'eslint .' }, devDependencies: { vitest: '^2' } }),
    'package-lock.json': '{}',
    'Makefile': 'test:\n\tpytest\nclean:\n\trm -rf x\n',
  };
  it('reads how the project builds and tests', () => {
    const c = projectCommands(memorySource(files));
    expect(c).toMatchObject({ manager: 'npm', runner: 'vitest', scripts: { test: 'npm test', build: 'npm run build', lint: 'npm run lint' }, make: ['test'] });
    expect(runTests(c, ['a.test.ts', 'b.test.ts'])).toBe('npx vitest run a.test.ts b.test.ts');
    expect(runTests(c, [])).toBeUndefined();
    expect(projectCommands(memorySource({ 'pnpm-lock.yaml': '', 'package.json': '{}' })).manager).toBe('pnpm');
  });
  it('finds the tests that call code, import its file, or share its name', () => {
    const src = {
      ...files,
      'src/money.ts': 'export function total(a: number[]) {\n  return a.length;\n}\n',
      'src/use.ts': "import { total } from './money';\nexport function bill() {\n  return total([1]);\n}\n",
      'test/use.test.ts': "import { bill } from '../src/use';\ntest('b', () => bill());\n",
      'src/money.test.ts': "test('x', () => {});\n",
    };
    const g: Graph = {
      version: 1, root: '/x',
      nodes: [
        { id: 'file:src/money.ts', kind: 'file', name: 'src/money.ts' },
        { id: 'file:src/use.ts', kind: 'file', name: 'src/use.ts' },
        { id: 'file:test/use.test.ts', kind: 'file', name: 'test/use.test.ts' },
        { id: 'file:src/money.test.ts', kind: 'file', name: 'src/money.test.ts' },
        { id: 'fn:total', kind: 'function', name: 'total', loc: { file: 'src/money.ts', startLine: 1, endLine: 3 } },
        { id: 'fn:bill', kind: 'function', name: 'bill', loc: { file: 'src/use.ts', startLine: 2, endLine: 4 } },
        { id: 'fn:t', kind: 'function', name: 'anon', loc: { file: 'test/use.test.ts', startLine: 2, endLine: 2 } },
      ],
      edges: [
        { from: 'fn:bill', to: 'fn:total', kind: 'calls', confidence: 'exact' },
        { from: 'fn:t', to: 'fn:bill', kind: 'calls', confidence: 'exact' },
      ],
    };
    const a = testsFor(makeCtx(g, memorySource(src)), 'total').text;
    expect(a).toContain('test/use.test.ts  (calls it)');
    expect(a).toContain('src/money.test.ts  (named after it)');
    expect(a).toContain('Run: npx vitest run test/use.test.ts src/money.test.ts');
    expect(a).toContain('Whole suite: npm test');
  });
});

describe('signatureChanges', () => {
  const mk = (sig: string) => {
    const files = { 'a.ts': `${sig} {\n  return 1;\n}\n`, 'b.ts': 'function user() {\n  return load(1);\n}\n' };
    const g: Graph = {
      version: 1, root: '/x',
      nodes: [
        { id: 'function:a.ts:load:1', kind: 'function', name: 'load', language: 'ts', loc: { file: 'a.ts', startLine: 1, endLine: 3 } },
        { id: 'function:b.ts:user:1', kind: 'function', name: 'user', language: 'ts', loc: { file: 'b.ts', startLine: 1, endLine: 3 } },
      ],
      edges: [{ from: 'function:b.ts:user:1', to: 'function:a.ts:load:1', kind: 'calls', confidence: 'exact', evidence: { file: 'b.ts', startLine: 2, endLine: 2 } }],
    };
    return makeCtx(g, memorySource(files));
  };
  it('reports a changed declaration with the callers to update', () => {
    const c = signatureChanges(mk('function load(id: number)'), mk('function load(id: number, opts?: Opts)'));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ name: 'load', before: 'function load(id: number)', after: 'function load(id: number, opts?: Opts)', callers: [{ name: 'user', file: 'b.ts', line: 2 }] });
  });
  it('ignores formatting-only changes', () => {
    expect(signatureChanges(mk('function load(id: number)'), mk('function  load( id: number )'))).toEqual([]);
  });
});

describe('runBatch', () => {
  it('answers several questions with one cost line, counting shared files once', () => {
    const one = readSymbol(ctx, 'getInvoice');
    const both = runBatch(ctx, [{ op: 'symbol', arg: 'getInvoice' }, { op: 'usages', arg: 'getInvoice' }, { op: 'trace', arg: 'createInvoice', to: 'buildInvoice' }]);
    expect(both.text).toContain('### symbol getInvoice');
    expect(both.text).toContain('### usages getInvoice');
    expect(both.text).toContain('### trace createInvoice → buildInvoice');
    expect(both.text.match(/\[~/g)).toHaveLength(1);
    expect(both.naive).toBeLessThan(one.naive * 4);
  });
  it('caps the number of questions', () => {
    const many = runBatch(ctx, Array.from({ length: 12 }, () => ({ op: 'symbol' as const, arg: 'getInvoice' })));
    expect(many.text).toContain('only the first 8 of 12');
  });
});
