import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { linkHttp } from '@codeatlas/adapters';
import { analyzePy } from '@codeatlas/analyzer-py';
import { analyzeTs } from '@codeatlas/analyzer-ts';
import { mergeGraphs, type Finding, type Graph } from '@codeatlas/core';
import { runDetectors } from '@codeatlas/detectors';
import { fsSource } from './source';

export { fsSource } from './source';

export interface ScanResult {
  graph: Graph;
  findings: Finding[];
  warnings: string[];
  stats: {
    files: number;
    functions: number;
    routes: number;
    endpoints: number;
    edgesByKind: Record<string, number>;
    unresolvedCalls: number;
    skippedGenerated: number;
    usedGitFileList: boolean;
    findingsByKind: Record<string, number>;
    ms: { typescript: number; python: number; link: number; detect: number };
  };
}

const tally = <T>(items: T[], key: (t: T) => string): Record<string, number> =>
  items.reduce<Record<string, number>>((acc, i) => ((acc[key(i)] = (acc[key(i)] ?? 0) + 1), acc), {});

/**
 * The files git considers part of the project: tracked plus untracked, minus everything .gitignore excludes.
 * Undefined outside a git repository (or when git yields nothing), where the analyzers fall back to skipping
 * well-known build folders.
 */
export function projectFiles(root: string): string[] | undefined {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const files = out.split('\0').filter(Boolean);
    return files.length > 0 ? files : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Scans a repo (read-only): TypeScript/JavaScript + Python analyzers, cross-layer HTTP linking,
 * then detectors. Everything is deterministic except `stats.ms`.
 */
export function scanRepo(rootDir: string): ScanResult {
  const root = path.resolve(rootDir);
  const warnings: string[] = [];

  const files = projectFiles(root);
  const skipped: string[] = [];

  let t = Date.now();
  const ts = analyzeTs(root, { files, onSkip: (rel) => skipped.push(rel) });
  const msTs = Date.now() - t;

  t = Date.now();
  const py = analyzePy(root, { files });
  if (py.warning) warnings.push(py.warning);
  skipped.push(...py.skipped);
  if (skipped.length > 0) {
    const sample = [...skipped].sort().slice(0, 2).join(', ');
    warnings.push(`Skipped ${skipped.length} generated or minified file${skipped.length === 1 ? '' : 's'} (for example ${sample}). Findings in machine-written code are noise.`);
  }
  const msPy = Date.now() - t;

  t = Date.now();
  const merged = mergeGraphs(root, [ts, ...(py.graph ? [py.graph] : [])]);
  const graph = linkHttp(merged);
  const msLink = Date.now() - t;

  t = Date.now();
  const findings = runDetectors(graph, fsSource(root));
  const msDetect = Date.now() - t;

  const kinds = tally(graph.nodes, (n) => n.kind);
  return {
    graph,
    findings,
    warnings,
    stats: {
      files: kinds.file ?? 0,
      functions: kinds.function ?? 0,
      routes: kinds.route ?? 0,
      endpoints: kinds.endpoint ?? 0,
      edgesByKind: tally(graph.edges, (e) => `${e.kind}/${e.confidence}`),
      skippedGenerated: skipped.length,
      usedGitFileList: files !== undefined,
      unresolvedCalls: graph.edges.filter((e) => e.kind === 'calls' && e.confidence === 'heuristic').length,
      findingsByKind: tally(findings, (f) => `${f.kind}/${f.certainty}`),
      ms: { typescript: msTs, python: msPy, link: msLink, detect: msDetect },
    },
  };
}
