import { describe, expect, it } from 'vitest';
import { memorySource, type Graph } from '@codeatlas/core';
import { indexKnowledge, isStale, knowledgeReport, makeCtx, makeNote, planFootprint, scopeCheck } from '../src/index';

const files: Record<string, string> = {
  'docs/adr/0003-use-postgres.md': '# Use Postgres for orders\n\nStatus: Accepted\n\nWe store orders in Postgres because `src/orders.ts` needs transactions.\n',
  '.github/CODEOWNERS': '# owners\n/src/billing/ @team-billing\n*.py @py-team\n',
  'src/billing/README.md': '# Billing\n\nEverything that turns orders into invoices. Never call the payment API directly from here.\n',
  'src/orders.ts': 'export function place(o) {\n  // TODO: validate currency before saving\n  return save(o);\n}\nexport function save(o) {\n  return o;\n}\n',
  'src/billing/invoice.ts': 'import { place } from "../orders";\nexport function bill() {\n  return place({});\n}\n',
};
const graph: Graph = {
  version: 1, root: '/x',
  nodes: [
    { id: 'file:src/orders.ts', kind: 'file', name: 'src/orders.ts' },
    { id: 'file:src/billing/invoice.ts', kind: 'file', name: 'src/billing/invoice.ts' },
    { id: 'f:place', kind: 'function', name: 'place', language: 'ts', loc: { file: 'src/orders.ts', startLine: 1, endLine: 4 } },
    { id: 'f:save', kind: 'function', name: 'save', language: 'ts', loc: { file: 'src/orders.ts', startLine: 5, endLine: 7 } },
    { id: 'f:bill', kind: 'function', name: 'bill', language: 'ts', loc: { file: 'src/billing/invoice.ts', startLine: 2, endLine: 4 } },
  ],
  edges: [
    { from: 'f:place', to: 'f:save', kind: 'calls', confidence: 'exact' },
    { from: 'f:bill', to: 'f:place', kind: 'calls', confidence: 'exact' },
  ],
};
const code = new Set(['src/orders.ts', 'src/billing/invoice.ts']);

describe('knowledge already written down', () => {
  const k = indexKnowledge(Object.keys(files), memorySource(files), code);
  it('indexes decisions with their status and the code they mention', () => {
    const adr = k.find((x) => x.kind === 'decision')!;
    expect(adr.title).toBe('Use Postgres for orders (accepted)');
    expect(adr.about).toEqual(['src/orders.ts']);
  });
  it('indexes owners, folder READMEs and code markers with their source line', () => {
    expect(k.filter((x) => x.kind === 'owner').map((x) => x.title)).toEqual(['/src/billing/ owned by @team-billing', '*.py owned by @py-team']);
    expect(k.find((x) => x.kind === 'readme')!.text).toContain('Never call the payment API directly');
    const todo = k.find((x) => x.kind === 'marker')!;
    expect(todo).toMatchObject({ title: 'TODO in src/orders.ts:2', text: 'validate currency before saving', source: { file: 'src/orders.ts', line: 2 } });
  });
  it('answers about a function from what concerns its file and folder', () => {
    const ctx = makeCtx(graph, memorySource(files));
    const a = knowledgeReport(ctx, k, 'place').text;
    expect(a).toContain('[decision] Use Postgres for orders');
    expect(a).toContain('[marker] TODO in src/orders.ts:2');
    expect(knowledgeReport(ctx, k, 'src/billing/invoice.ts').text).toContain('[folder] src/billing: Billing');
  });
});

describe('notes', () => {
  it('pins a note to the code it cites and marks it stale when that code changes', () => {
    const ctx = makeCtx(graph, memorySource(files));
    const note = makeNote(ctx, 'save() must stay idempotent: retries call it twice.', ['save', 'src/orders.ts:5-7']);
    expect(typeof note).toBe('object');
    expect(isStale(ctx, note as never)).toBe(false);
    const changed = makeCtx(graph, memorySource({ ...files, 'src/orders.ts': files['src/orders.ts'].replace('return o;', 'return { ...o };') }));
    expect(isStale(changed, note as never)).toBe(true);
    expect(knowledgeReport(changed, [note as never], 'save').text).toContain('stale: the code it cites has changed');
  });
  it('refuses a note that cites nothing real', () => {
    expect(makeNote(makeCtx(graph, memorySource(files)), 'x', ['nope.ts:3'])).toContain('Cannot find');
  });
});

describe('plans', () => {
  const ctx = makeCtx(graph, memorySource(files));
  it('expects callers of the planned code to need a look', () => {
    const fp = planFootprint(ctx, { goal: 'change place', files: [], symbols: ['place'] });
    expect([...fp.planned]).toEqual(['src/orders.ts']);
    expect(fp.expected.get('src/billing/invoice.ts')).toBe('calls place');
  });
  it('flags edits that nothing in the plan explains', () => {
    const s = scopeCheck(ctx, { goal: 'change save', files: [], symbols: ['save'] }, ['src/orders.ts', 'src/unrelated.ts']);
    expect(s.unexpected).toEqual(['src/unrelated.ts']);
    expect(s.untouched).toEqual([]);
  });
});
