import { describe, expect, it } from 'vitest';
import { memorySource, type Graph } from '@codeatlas/core';
import { makeCtx, readSymbol, skeletonOf } from '../src/index';

const ts = [
  'export async function sync(user, opts) {',
  '  const base = opts.base;',
  '  const rows = await db.load(user.id);',
  '  let total = 0;',
  '  for (const r of rows) {',
  '    total += r.amount;',
  '    total = round(total);',
  '    if (r.flag) {',
  '      log(r);',
  '      continue;',
  '    }',
  '  }',
  '  if (!total) {',
  '    throw new Error("empty");',
  '  } else if (total > base) {',
  '    total -= base;',
  '  }',
  '  const shaped = { total, user: user.id, at: Date.now() };',
  '  try {',
  '    await save(shaped);',
  '  } catch (e) {',
  '    report(e);',
  '  }',
  '  return shaped;',
  '}',
].join('\n');
const py = [
  'def sync(user, opts):',
  '    """Sync one user.',
  '',
  '    Long description.',
  '    """',
  '    base = opts.base',
  '    rows = db.load(user.id)',
  '    total = 0',
  '    for r in rows:',
  '        total += r.amount',
  '        if r.flag:',
  '            log(r)',
  '    shaped = {"total": total}',
  '    return shaped',
].join('\n');
const graph: Graph = {
  version: 1, root: '/x', edges: [],
  nodes: [
    { id: 'f:ts', kind: 'function', name: 'sync', language: 'ts', loc: { file: 'a.ts', startLine: 1, endLine: 25 } },
    { id: 'f:py', kind: 'function', name: 'sync', language: 'py', loc: { file: 'b.py', startLine: 1, endLine: 14 } },
  ],
};
const ctx = makeCtx(graph, memorySource({ 'a.ts': ts, 'b.py': py }));

describe('skeletons', () => {
  it('keeps headers, calls and exits with their real line numbers (TypeScript)', () => {
    const s = skeletonOf(ctx, graph.nodes[0])!;
    for (const line of ['1 | export async function sync', ' 3 |   const rows = await db.load', ' 5 |   for (const r of rows)', ' 8 |     if (r.flag)', '10 |       continue;', '14 |     throw new Error', '15 |   } else if', '19 |   try {', '20 |     await save(shaped);', '21 |   } catch (e)', '24 |   return shaped;']) expect(s.text).toContain(line);
    expect(s.text).not.toContain('const base = opts.base');
    expect(s.text).not.toContain('const shaped = {');
    expect(s.text).toContain('⋮');
    expect(s.kept).toBeLessThan(s.total * 0.75);
  });
  it('does the same from indentation (Python), keeping the docstring summary only', () => {
    const s = skeletonOf(ctx, graph.nodes[1])!;
    for (const line of [' 1 | def sync', ' 2 |     """Sync one user.', ' 7 |     rows = db.load', ' 9 |     for r in rows:', '11 |         if r.flag:', '12 |             log(r)', '14 |     return shaped']) expect(s.text).toContain(line);
    expect(s.text).not.toContain('Long description');
    expect(s.text).not.toContain('base = opts.base');
  });
  it('is what read_symbol shows in skeleton mode, and says how to read the rest', () => {
    const a = readSymbol(ctx, 'f:ts', { mode: 'skeleton', bare: true });
    expect(a.text).toMatch(/skeleton: \d+ of 25 lines/);
    expect(a.text).not.toContain('const base');
  });
});
