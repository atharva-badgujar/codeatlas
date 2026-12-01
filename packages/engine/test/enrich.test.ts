import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanRepo } from '../src/index';

describe('function complexity and doc comments', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-enrich-test-'));
  fs.writeFileSync(path.join(dir, 'a.ts'), [
    '/** Pick the fee. Second sentence is dropped. */',
    'export function fee(a: number, late: boolean): number {',
    '  if (a > 10 && late) return 1;', //           if +1, && +1
    '  for (const x of [1, 2]) { a += x ? 1 : 0; }', // for +1, ?: +1
    '  const inner = () => (a > 1 ? 2 : 3);', //      nested: not counted here
    '  try { a += 1; } catch { a = 0; }', //          catch +1
    '  return a ?? 0;', //                          ?? +1
    '}',
    '// A plain helper',
    'export const plain = (x: number) => x + 1;',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'b.py'), [
    'def total(values, strict=False):',
    '    """Sum the values. Ignores None."""',
    '    if strict and not values:', //  if +1, and +1
    '        raise ValueError()',
    '    out = [v for v in values if v]', // comprehension +1, its if +1
    '    while out:', //                 while +1
    '        out.pop()',
    '    def inner():',
    '        if True: return 1', //       nested: not counted here
    '    try:',
    '        pass',
    '    except Exception:', //          except +1
    '        pass',
    '    return 1 if out else 0', //      ternary +1
  ].join('\n'));
  const g = scanRepo(dir).graph;
  const fn = (name: string) => g.nodes.find((n) => n.kind === 'function' && n.name === name)!;
  fs.rmSync(dir, { recursive: true, force: true });

  it('counts decision points per function (McCabe), TypeScript', () => {
    expect(fn('fee').meta?.complexity).toBe(7);
    expect(fn('plain').meta?.complexity).toBe(1);
    expect(fn('inner').meta?.complexity).toBe(2);
  });
  it('counts decision points per function (McCabe), Python', () => {
    expect(fn('total').meta?.complexity).toBe(8);
  });
  it('keeps the first sentence of the doc comment', () => {
    expect(fn('fee').meta?.doc).toBe('Pick the fee.');
    expect(fn('plain').meta?.doc).toBe('A plain helper');
    expect(fn('total').meta?.doc).toBe('Sum the values.');
  });
});
