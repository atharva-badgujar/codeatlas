import { describe, expect, it } from 'vitest';
import { memorySource } from '@codeatlas/core';
import { contentHash, parseCoverage, toEvidence } from '../src/index';

const istanbul = JSON.stringify({
  '/ci/build/app/src/cart.ts': {
    path: '/ci/build/app/src/cart.ts',
    statementMap: { 0: { start: { line: 2 }, end: { line: 2 } }, 1: { start: { line: 3 }, end: { line: 4 } }, 2: { start: { line: 6 }, end: { line: 6 } } },
    s: { 0: 5, 1: 0, 2: 1 },
  },
});
const lcov = 'TN:\nSF:/home/x/app/src/cart.ts\nDA:2,5\nDA:3,0\nDA:6,1\nend_of_record\nSF:/elsewhere/vendor/lib.js\nDA:1,1\nend_of_record\n';
const covpy = JSON.stringify({
  meta: { version: '7.4' },
  files: { 'pkg/shop.py': { executed_lines: [1, 2, 5], missing_lines: [3], contexts: { 2: ['tests/test_shop.py::test_total|run'], 5: ['', 'tests/test_shop.py::test_refund|run'] } } },
});

describe('coverage parsing', () => {
  it('reads Istanbul statements: a line ran if any statement on it ran', () => {
    const c = parseCoverage(istanbul).files.get('/ci/build/app/src/cart.ts')!;
    expect([...c.covered].sort()).toEqual([2, 6]);
    expect([...c.uncovered].sort()).toEqual([3, 4]);
  });
  it('reads LCOV', () => {
    const c = parseCoverage(lcov);
    expect(c.format).toBe('lcov');
    expect([...c.files.get('/home/x/app/src/cart.ts')!.uncovered]).toEqual([3]);
  });
  it('reads coverage.py JSON with per-test contexts', () => {
    const c = parseCoverage(covpy).files.get('pkg/shop.py')!;
    expect([...c.uncovered]).toEqual([3]);
    expect([...c.tests!.keys()].sort()).toEqual(['tests/test_shop.py::test_refund', 'tests/test_shop.py::test_total']);
  });
  it('refuses anything else plainly', () => {
    expect(() => parseCoverage('hello')).toThrow(/Not a coverage report/);
  });
});

describe('matching a report to the project', () => {
  const src = { 'src/cart.ts': 'a\nb\nc\nd\ne\nf\n', 'pkg/shop.py': 'x\n', 'other/src/cart.ts': 'z\n' };
  it('matches by the longest unique path suffix, records content hashes, and lists what it could not place', () => {
    const { evidence, unmatched } = toEvidence(parseCoverage(lcov), ['src/cart.ts', 'pkg/shop.py'], memorySource(src), { importedAt: '2026-01-01T00:00:00Z' });
    expect(Object.keys(evidence.files)).toEqual(['src/cart.ts']);
    expect(evidence.files['src/cart.ts'].hash).toBe(contentHash(src['src/cart.ts']));
    expect(unmatched).toEqual(['/elsewhere/vendor/lib.js']);
  });
  it('does not guess when two project files share the suffix', () => {
    const { evidence } = toEvidence(parseCoverage('SF:cart.ts\nDA:1,1\nend_of_record\n'), ['src/cart.ts', 'other/src/cart.ts'], memorySource(src), { importedAt: 'x' });
    expect(Object.keys(evidence.files)).toEqual([]);
  });
});
