import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { entityId, sqlTables, type Graph, type GraphEdge, type GraphNode } from '@codeatlas/core';

export interface PyResult {
  graph?: Graph;
  warning?: string;
  /** Files left out because they look minified or generated. */
  skipped: string[];
}

/**
 * Runs the stdlib-only Python helper (`python/atlas_py.py`) on `rootDir`.
 * The helper parses with `ast` and never imports or executes the scanned code.
 * `python3 -I` (isolated mode) keeps the scanned repo off the helper's import path.
 */
export function analyzePy(rootDir: string, options: { files?: string[] } = {}): PyResult {
  const script = fileURLToPath(new URL('../python/atlas_py.py', import.meta.url));
  const res = spawnSync('python3', ['-I', script, path.resolve(rootDir)], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    // An explicit file list (the project's own `git ls-files`) goes in on stdin; none means "walk the folder".
    input: options.files ? JSON.stringify(options.files) : '',
  });
  if (res.error) return { skipped: [], warning: `python3 not available, Python files skipped: ${res.error.message}` };
  if (res.status !== 0) return { skipped: [], warning: `Python analyzer failed: ${(res.stderr ?? '').slice(0, 500)}` };
  try {
    const parsed = JSON.parse(res.stdout) as Graph & { skipped?: string[]; dataSql?: Array<{ from: string; text: string; file: string; line: number }> };
    const { skipped = [], dataSql = [], ...graph } = parsed;
    return { graph: withSql(graph as Graph, dataSql), skipped };
  } catch (err) {
    return { skipped: [], warning: `Python analyzer returned invalid JSON: ${(err as Error).message}` };
  }
}

/** SQL the helper found in execute()/text() calls, turned into table nodes and data edges with the shared SQL reader. */
function withSql(graph: Graph, found: Array<{ from: string; text: string; file: string; line: number }>): Graph {
  if (found.length === 0) return graph;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = new Map(graph.edges.map((e) => [`${e.kind}|${e.from}|${e.to}|${e.kind === 'data' ? e.label ?? '' : ''}`, e]));
  for (const f of found) {
    for (const t of sqlTables(f.text)) {
      const id = entityId('sql', t.table);
      if (!nodes.has(id)) nodes.set(id, { id, kind: 'entity', name: t.table, meta: { store: 'sql' } } satisfies GraphNode);
      const key = `data|${f.from}|${id}|${t.op}`;
      if (!edges.has(key)) edges.set(key, { from: f.from, to: id, kind: 'data', confidence: t.dynamic ? 'heuristic' : 'exact', evidence: { file: f.file, startLine: f.line, endLine: f.line }, label: t.op } satisfies GraphEdge);
    }
  }
  return {
    ...graph,
    nodes: [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    edges: [...edges.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, e]) => e),
  };
}
