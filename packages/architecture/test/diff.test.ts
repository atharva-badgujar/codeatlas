import { describe, expect, it } from 'vitest';
import type { Architecture } from '../src/index';
import { changeSummary, containersDiagram, diffArchitecture, renderMermaid, renderSvg } from '../src/index';

const container = (id: string, files = 3, components: string[] = ['a']) => ({
  id, name: id, path: id, kind: 'backend' as const, languages: ['ts' as const], files, functions: files * 2, routes: 1, endpoints: 0, findings: 0,
  components: components.map((c) => ({ id: `${id}/${c}`, name: c, path: `${id}/${c}`, files: 1, functions: 2, findings: 0 })),
});
const rel = (from: string, to: string, count = 1) => ({ from, to, kind: 'imports' as const, count, examples: [], cycle: false });
const arch = (over: Partial<Architecture>): Architecture => ({ name: 'p', containers: [], externals: [], relations: [], componentRelations: [], ...over });

const base = arch({ containers: [container('api'), container('web'), container('old')], relations: [rel('web', 'api', 1), rel('web', 'old')] });
const head = arch({
  containers: [container('api', 5, ['a', 'b']), container('web'), container('worker')],
  externals: [{ id: 'pg', name: 'PostgreSQL', kind: 'datastore', evidence: 'package.json' }],
  relations: [rel('web', 'api', 2), rel('worker', 'api')],
});

describe('diffArchitecture', () => {
  const d = diffArchitecture(base, head);
  const by = (id: string) => d.containers.find((c) => c.id === id);

  it('marks added, removed and modified containers; leaves the rest alone', () => {
    expect(by('worker')?.change).toBe('added');
    expect(by('old')?.change).toBe('removed');
    expect(by('api')?.change).toBe('modified');
    expect(by('web')?.change).toBeUndefined();
  });
  it('marks components inside a modified container', () => {
    expect(by('api')!.components.map((c) => [c.name, c.change])).toEqual([['a', undefined], ['b', 'added']]);
  });
  it('marks relations and externals', () => {
    const r = (f: string, t: string) => d.relations.find((x) => x.from === f && x.to === t)?.change;
    expect(r('web', 'api')).toBe('modified');
    expect(r('worker', 'api')).toBe('added');
    expect(r('web', 'old')).toBe('removed');
    expect(d.externals[0].change).toBe('added');
  });
  it('does not mutate its inputs and is deterministic', () => {
    expect(base.containers.every((c) => c.change === undefined)).toBe(true);
    expect(JSON.stringify(diffArchitecture(base, head))).toBe(JSON.stringify(d));
  });
  it('counts changes', () => {
    expect(changeSummary(d)).toEqual({ added: 5, removed: 3, modified: 2 });
  });
  it('shows no change between equal architectures', () => {
    expect(changeSummary(diffArchitecture(base, base))).toEqual({ added: 0, removed: 0, modified: 0 });
  });
});

describe('change rendering', () => {
  const diagram = containersDiagram(diffArchitecture(base, head));
  it('pairs colour with a symbol and a border class in the SVG', () => {
    const svg = renderSvg(diagram, { theme: 'light' });
    expect(svg).toContain('class="node added"');
    expect(svg).toContain('class="node removed"');
    expect(svg).toContain('class="node modified"');
    expect(svg).toContain('class="chg added"');
    expect(svg).toContain('removed (dashed)');
  });
  it('marks changes in Mermaid text too', () => {
    const m = renderMermaid(diagram);
    expect(m).toContain('classDef added');
    expect(m).toContain('+ worker');
    expect(m).toContain('− old');
  });
  it('draws nothing extra when there are no changes', () => {
    const svg = renderSvg(containersDiagram(base), { theme: 'light' });
    expect(svg).not.toContain('class="chg');
    expect(svg).not.toContain('removed (dashed)');
  });
});
