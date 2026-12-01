import { describe, expect, it } from 'vitest';
import { fileId, functionId, memorySource, type Graph, type GraphNode } from '@codeatlas/core';
import { detectDuplicates, detectUnusedFunctions, runDetectors } from '../src/index';

// Detectors run on a hand-built graph plus an in-memory Source: no folders, no git, no parser.
const body = (name: string, suffix: string): string =>
  `function ${name}(items) {\n  const out = [];\n  for (const item of items) {\n    if (item.active && item.count > 0) {\n      out.push(item.count * 2 + ${suffix});\n    }\n  }\n  return out.filter(Boolean).map((x) => x + 1);\n}\n`;

const fn = (file: string, name: string, endLine: number, meta: GraphNode['meta'] = {}): GraphNode => ({
  id: functionId(file, name, 1),
  kind: 'function',
  name,
  loc: { file, startLine: 1, endLine },
  language: 'js',
  meta: { exported: false, method: false, ...meta },
});
const file = (name: string): GraphNode => ({ id: fileId(name), kind: 'file', name, language: 'js' });
const graphOf = (nodes: GraphNode[]): Graph => ({ version: 1, root: '/virtual', nodes, edges: [] });

describe('detectors with an in-memory source', () => {
  const source = memorySource({
    'a.js': body('totals', '1'),
    'b.js': body('sums', '2'),
    'c.js': 'function lonely() {\n  return 1;\n}\n',
    'bom.js': `﻿${body('totals', '1')}`,
  });

  it('finds functions that are identical once names and literals are ignored', () => {
    const graph = graphOf([file('a.js'), file('b.js'), fn('a.js', 'totals', 9), fn('b.js', 'sums', 9)]);
    const found = detectDuplicates(graph, source);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'duplicate-code', certainty: 'likely' });
    expect(found[0].nodeIds).toHaveLength(2);
  });

  it('reports a copy as certain only when the text is identical, and reads a BOM-prefixed file the same', () => {
    const graph = graphOf([file('a.js'), file('bom.js'), fn('a.js', 'totals', 9), fn('bom.js', 'totals', 9)]);
    expect(detectDuplicates(graph, source)[0]).toMatchObject({ certainty: 'certain' });
  });

  it('treats an unreadable file as having no clones instead of failing', () => {
    const graph = graphOf([file('a.js'), file('missing.js'), fn('a.js', 'totals', 9), fn('missing.js', 'totals', 9)]);
    expect(detectDuplicates(graph, source)).toEqual([]);
  });

  it('downgrades an unused function whose name still appears elsewhere in the code', () => {
    const src = memorySource({ 'a.js': 'function helper() {\n  return 1;\n}\n', 'b.js': "const name = 'helper';\n" });
    const graph = graphOf([file('a.js'), file('b.js'), fn('a.js', 'helper', 3)]);
    const [finding] = detectUnusedFunctions(graph, src);
    expect(finding).toMatchObject({ kind: 'unused-function', certainty: 'possible' });
    expect(detectUnusedFunctions(graph, memorySource({ 'a.js': 'function helper() {\n  return 1;\n}\n' }))[0].certainty).toBe('likely');
  });

  it('runs every detector through one entry point', () => {
    const graph = graphOf([file('c.js'), fn('c.js', 'lonely', 3)]);
    expect(runDetectors(graph, source).map((f) => f.kind)).toEqual(['unused-function']);
  });
});
