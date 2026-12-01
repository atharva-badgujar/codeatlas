import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scanRepo, type ScanResult } from '@codeatlas/engine';
import type { Finding, Graph, HistoryData, RuntimeEvidence } from '@codeatlas/core';
import { blameCommits, mineHistory } from '@codeatlas/history';
import { writeScan } from './results';

const FILE = 'fingerprint.txt';

/**
 * A hash of the project's file list with each file's size and modification time, so "has anything changed since the last
 * scan?" costs a few milliseconds instead of a scan. null outside a git repository, where every call scans.
 */
export function fingerprint(project: string, version: string): string | null {
  const ls = spawnSync('git', ['-C', project, 'ls-files', '-z', '-c', '-o', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (ls.status !== 0) return null;
  const hash = crypto.createHash('sha1').update(`${version}\0`);
  for (const rel of ls.stdout.split('\0').filter(Boolean).sort()) {
    try {
      const st = fs.statSync(path.join(project, rel));
      hash.update(`${rel}\0${st.size}\0${Math.round(st.mtimeMs)}\n`);
    } catch {
      /* deleted but still listed: leave it out, the next listing will not have it */
    }
  }
  return hash.digest('hex');
}

const readJson = <T>(dir: string, name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as T;

export interface Loaded {
  result: ScanResult;
  /** True when the results of an earlier scan were still valid and nothing was rescanned. */
  cached: boolean;
}

/**
 * The scan for a project: the one already on disk when no file has changed, otherwise a fresh scan that is written for
 * the next call (and for the viewer). Agents call this on every question, so a repeat costs almost nothing.
 */
export function loadOrScan(project: string, out: string, version: string, options: { fresh?: boolean } = {}): Loaded {
  const now = fingerprint(project, version);
  if (now && !options.fresh) {
    try {
      if (fs.readFileSync(path.join(out, FILE), 'utf8').trim() === now) {
        const meta = readJson<{ warnings: string[]; stats: ScanResult['stats'] }>(out, 'meta.json');
        return { cached: true, result: { graph: readJson<Graph>(out, 'graph.json'), findings: readJson<Finding[]>(out, 'findings.json'), warnings: meta.warnings, stats: meta.stats } };
      }
    } catch {
      /* no usable earlier scan */
    }
  }
  const result = scanRepo(project);
  writeScan(out, project, result);
  if (now) fs.writeFileSync(path.join(out, FILE), now);
  else fs.rmSync(path.join(out, FILE), { force: true });
  return { cached: false, result };
}

/**
 * Git history for a project, mined once per HEAD commit and kept beside the results (never in the project). Undefined
 * outside a git repository. Blame is looked up per request, so it always matches the code on disk.
 */
export function loadHistory(project: string, out: string): { history?: HistoryData; blame?: (file: string, start: number, end: number) => Set<string> } {
  const head = spawnSync('git', ['-C', project, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) return {};
  const sha = head.stdout.trim();
  const file = path.join(out, 'history.json');
  let history: HistoryData | undefined;
  try {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as HistoryData & { key?: string };
    if (cached.key === sha) history = cached;
  } catch {
    /* none yet */
  }
  if (!history) {
    try {
      history = mineHistory(project);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...history, key: sha }));
    } catch {
      return {};
    }
  }
  return { history, blame: (f, start, end) => blameCommits(project, f, start, end) };
}

/** Imported coverage for a project (`codeatlas evidence import`), or undefined. Stored beside the results, never in the project. */
export function loadEvidence(out: string): RuntimeEvidence | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(out, 'evidence.json'), 'utf8')) as RuntimeEvidence;
  } catch {
    return undefined;
  }
}

/** Everything a context needs besides the graph: history and blame from git, and imported coverage. */
export function contextExtras(project: string, out: string) {
  return { ...loadHistory(project, out), evidence: loadEvidence(out) };
}

/** The last scan, only if no file has changed since (no scanning here: for hooks that must return at once). */
export function cachedScan(project: string, out: string, version: string): ScanResult | undefined {
  const now = fingerprint(project, version);
  if (!now) return undefined;
  try {
    if (fs.readFileSync(path.join(out, FILE), 'utf8').trim() !== now) return undefined;
    const meta = readJson<{ warnings: string[]; stats: ScanResult['stats'] }>(out, 'meta.json');
    return { graph: readJson<Graph>(out, 'graph.json'), findings: readJson<Finding[]>(out, 'findings.json'), warnings: meta.warnings, stats: meta.stats };
  } catch {
    return undefined;
  }
}
