import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scanRepo } from '../src/index';

const dir = fileURLToPath(new URL('../../../fixtures/data', import.meta.url));
const expected = (JSON.parse(fs.readFileSync(`${dir}/EXPECTED.json`, 'utf8')) as { data: string[] }).data;

describe('data access (fixtures/data)', () => {
  const g = scanRepo(dir).graph;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const found = g.edges
    .filter((e) => e.kind === 'data')
    .map((e) => {
      const from = byId.get(e.from)!;
      const to = byId.get(e.to)!;
      return `${from.loc?.file}:${from.name} -> ${to.meta?.store}:${to.name} ${e.label}`;
    })
    .sort();

  it('finds every read, write and delete in the answer key', () => {
    for (const line of expected) expect(found).toContain(line);
  });
  it('finds nothing else (no invented tables)', () => {
    expect(found.filter((f) => !expected.includes(f))).toEqual([]);
  });
  it('marks a table name built at run time as uncertain', () => {
    const dyn = g.edges.find((e) => e.kind === 'data' && e.to === 'entity:sql:${table}');
    expect(dyn?.confidence).toBe('heuristic');
  });
});
