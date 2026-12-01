import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS module
import { canBack, canForward, describeRoute, pruneStale, pushRecent, replaceCurrent, startTrail, togglePin, visit } from '../src/trail.js';

const data = {
  graph: { nodes: [
    { id: 'file:src/a.ts', kind: 'file', name: 'src/a.ts' },
    { id: 'function:src/a.ts:run:3', kind: 'function', name: 'run', loc: { file: 'src/a.ts', startLine: 3 } },
  ] },
  findings: [{ id: 'f1', title: 'Import cycle', kind: 'import-cycle' }],
};

describe('history trail', () => {
  it('tracks back, forward and new branches', () => {
    let t = startTrail('#/a');
    expect(canBack(t)).toBe(false);
    t = visit(visit(t, '#/b'), '#/c');
    expect(t.i).toBe(2);
    t = visit(t, '#/b');
    expect(t.i).toBe(1);
    expect(canForward(t)).toBe(true);
    t = visit(t, '#/d');
    expect(t.seen).toEqual(['#/a', '#/b', '#/d']);
  });
  it('replace does not add an entry', () => {
    const t = replaceCurrent(startTrail('#/a'), '#/a?q=1');
    expect(t.seen).toEqual(['#/a?q=1']);
  });
});

describe('recent and pins', () => {
  it('lists a place once, newest first, capped', () => {
    const e = (key: string) => ({ key, title: key, section: 's', href: `#/${key}` });
    let l = pushRecent([], e('a'));
    l = pushRecent(pushRecent(l, e('b')), e('a'));
    expect(l.map((x: any) => x.key)).toEqual(['a', 'b']);
    expect(pushRecent(l, e('c'), 2).map((x: any) => x.key)).toEqual(['c', 'a']);
  });
  it('toggles pins', () => {
    const e = { key: 'a', title: 'a', section: 's', href: '#/a' };
    expect(togglePin(togglePin([], e), e)).toEqual([]);
  });
  it('drops places that no longer exist', () => {
    const l = [{ key: 'issue:f1' }, { key: 'issue:gone' }, { key: 'code:src/a.ts' }, { key: 'code:x.ts' }, { key: 'maps:calls:function:src/a.ts:run:3' }, { key: 'system' }];
    expect(pruneStale(l, data).map((x: any) => x.key)).toEqual(['issue:f1', 'code:src/a.ts', 'maps:calls:function:src/a.ts:run:3', 'system']);
  });
});

describe('describeRoute', () => {
  it('builds a clickable path for a file', () => {
    const r = describeRoute('code', { file: 'src/deep/a.ts', line: '3' }, data);
    expect(r.key).toBe('code:src/deep/a.ts');
    expect(r.crumbs.map((c: any) => c.label)).toEqual(['Code', 'src', 'deep', 'a.ts:3']);
    const owned = describeRoute('code', { file: 'src/deep/a.ts' }, { ...data, architecture: { containers: [{ path: 'src' }] } });
    expect(owned.crumbs[1].href).toBe('#/system?c=src');
    expect(describeRoute('system', { c: 'packages/x' }, data).crumbs.map((c: any) => c.label)).toEqual(['System', 'x']);
    expect(r.crumbs.at(-1).href).toBeUndefined();
  });
  it('links a function map back to its file', () => {
    const r = describeRoute('maps', { t: 'function:src/a.ts:run:3' }, data);
    expect(r.crumbs.map((c: any) => c.label)).toEqual(['Maps', 'Calls', 'a.ts', 'run']);
    expect(r.crumbs[2].href).toContain('code');
  });
  it('names an issue and survives unknown ids', () => {
    expect(describeRoute('issue', { id: 'f1' }, data).title).toBe('Import cycle');
    expect(describeRoute('issue', { id: 'zz' }, data).title).toBe('Issue');
  });
});
