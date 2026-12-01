import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fileId, type Graph } from '@codeatlas/core';
import { analyzeTs } from '../src/index';

const fixture = fileURLToPath(new URL('../../../fixtures/ts-basic', import.meta.url));
const graph: Graph = analyzeTs(fixture);

const fnId = (file: string, name: string): string => {
  const hit = graph.nodes.find((n) => n.kind === 'function' && n.id.startsWith(`fn:${file}#${name}@`));
  if (!hit) throw new Error(`function ${name} not found in ${file}`);
  return hit.id;
};
const hasEdge = (kind: string, from: string, to: string, confidence = 'exact'): boolean =>
  graph.edges.some((e) => e.kind === kind && e.from === from && e.to === to && e.confidence === confidence);

describe('analyzeTs on fixtures/ts-basic', () => {
  it('finds file-to-file imports, including the planted cycle', () => {
    expect(hasEdge('imports', fileId('src/index.ts'), fileId('src/a.ts'))).toBe(true);
    expect(hasEdge('imports', fileId('src/a.ts'), fileId('src/b.ts'))).toBe(true);
    expect(hasEdge('imports', fileId('src/b.ts'), fileId('src/a.ts'))).toBe(true);
    expect(hasEdge('imports', fileId('src/a.ts'), fileId('src/util.ts'))).toBe(true);
  });

  it('resolves CommonJS require() as an import', () => {
    expect(hasEdge('imports', fileId('src/legacy.js'), fileId('src/util.ts'))).toBe(true);
  });

  it('labels require() inside a function as a lazy import, but not a top-level require()', () => {
    const find = (from: string, to: string) =>
      graph.edges.find((e) => e.kind === 'imports' && e.from === fileId(from) && e.to === fileId(to));
    expect(find('src/lazy.js', 'src/a.ts')?.label).toBe('lazy');
    expect(find('src/legacy.js', 'src/util.ts')?.label).toBeUndefined();
  });

  it('resolves calls across files, including arrow functions', () => {
    expect(hasEdge('calls', fnId('src/a.ts', 'run'), fnId('src/b.ts', 'helper'))).toBe(true);
    expect(hasEdge('calls', fnId('src/a.ts', 'run'), fnId('src/util.ts', 'fmt'))).toBe(true);
    expect(hasEdge('calls', fnId('src/b.ts', 'loop'), fnId('src/a.ts', 'run'))).toBe(true);
  });

  it('attributes top-level calls to the file', () => {
    expect(hasEdge('calls', fileId('src/index.ts'), fnId('src/a.ts', 'run'))).toBe(true);
  });

  it('leaves the planted unused function with no callers', () => {
    const id = fnId('src/util.ts', 'neverUsed');
    expect(graph.edges.filter((e) => e.kind === 'calls' && e.to === id)).toHaveLength(0);
  });

  it('does not turn library calls into edges', () => {
    expect(graph.nodes.some((n) => n.id.includes('console'))).toBe(false);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(analyzeTs(fixture))).toBe(JSON.stringify(graph));
  });
});
