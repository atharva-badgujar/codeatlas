import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanRepo } from '@codeatlas/engine';

describe('src-layout Python packages', () => {
  it('resolves `import pkg` from tests to src/pkg, so tests are linked to the code they call', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-srclayout-test-'));
    const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
    put('src/shop/__init__.py', 'from .cart import total\n');
    put('src/shop/cart.py', 'def total(items):\n    return sum(items)\n');
    put('tests/test_cart.py', 'import shop\nfrom shop.cart import total\n\ndef test_total():\n    assert total([1]) == 1\n    assert shop.total([2]) == 2\n');
    const g = scanRepo(dir).graph;
    fs.rmSync(dir, { recursive: true, force: true });
    const imports = g.edges.filter((e) => e.kind === 'imports' && e.from === 'file:tests/test_cart.py').map((e) => e.to).sort();
    expect(imports).toEqual(['file:src/shop/__init__.py', 'file:src/shop/cart.py']);
    const calls = g.edges.filter((e) => e.kind === 'calls' && e.from.includes('test_total')).map((e) => e.to);
    expect(calls.some((t) => t.includes('src/shop/cart.py') && t.includes('total'))).toBe(true);
  });
});
