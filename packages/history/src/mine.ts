import { execFileSync } from 'node:child_process';
import type { HistoryData } from '@codeatlas/core';

export interface MineOptions {
  /** Read history up to this commit (default HEAD). The benchmark passes a parent commit, so the future cannot leak. */
  until?: string;
  maxCommits?: number;
  /** Commits touching more files than this are bulk changes (renames, formatting) and say nothing about coupling. */
  maxFiles?: number;
  /** Older commits count less: weight = 0.5^(age / halfLife). */
  halfLifeDays?: number;
}

const FIX = /\b(fix(e[sd])?|bug|bugfix|hotfix|revert|regression|crash|broken|patch(ed)?)\b/i;

interface Commit { sha: string; time: number; subject: string; files: Array<{ file: string; lines: number }> }

/** `git log --numstat` for the folder, paths relative to it. */
function readLog(dir: string, options: MineOptions): Commit[] {
  const args = ['-C', dir, 'log', '--no-merges', '--relative', '--numstat', '--format=%x1e%H%x1f%ct%x1f%s', '-n', String(options.maxCommits ?? 2000)];
  if (options.until) args.push(options.until);
  args.push('--', '.');
  const out = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const commits: Commit[] = [];
  for (const chunk of out.split('\x1e')) {
    const [head, ...rest] = chunk.split('\n');
    const [sha, time, subject] = head.split('\x1f');
    if (!sha) continue;
    const files: Commit['files'] = [];
    for (const l of rest) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
      if (!m) continue;
      // Renames show as `old => new` or `dir/{a => b}/f`: keep the new path.
      const file = m[3].replace(/\{[^}]*? => ([^}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/');
      files.push({ file, lines: (m[1] === '-' ? 0 : Number(m[1])) + (m[2] === '-' ? 0 : Number(m[2])) });
    }
    commits.push({ sha, time: Number(time), subject: subject ?? '', files });
  }
  return commits;
}

/**
 * What the history says about a folder: which files change together (co-change, Zimmermann et al.'s ROSE), how much each
 * file churns, and which commits were fixes. Commits are weighted by recency, so a coupling that stopped years ago fades.
 * Deterministic for a given commit range: ages are measured from the newest commit read, not from today.
 */
export function mineHistory(dir: string, options: MineOptions = {}): HistoryData {
  const commits = readLog(dir, options);
  const maxFiles = options.maxFiles ?? 30;
  const half = (options.halfLifeDays ?? 180) * 86400;
  const newest = commits.reduce((m, c) => Math.max(m, c.time), 0);
  const support = new Map<string, number>();
  const count = new Map<string, number>();
  const churn = new Map<string, number>();
  const pair = new Map<string, { w: number; n: number }>();
  const fixes = new Map<string, Array<{ sha: string; subject: string; time: number }>>();
  let total = 0;
  for (const c of commits) {
    const w = 0.5 ** ((newest - c.time) / half);
    const isFix = FIX.test(c.subject);
    for (const f of c.files) {
      churn.set(f.file, (churn.get(f.file) ?? 0) + w * f.lines);
      if (isFix) fixes.set(f.file, [...(fixes.get(f.file) ?? []), { sha: c.sha, subject: c.subject, time: c.time }].slice(0, 20));
    }
    if (c.files.length < 2 || c.files.length > maxFiles) continue;
    total += w;
    const names = [...new Set(c.files.map((f) => f.file))].sort();
    for (const a of names) {
      support.set(a, (support.get(a) ?? 0) + w);
      count.set(a, (count.get(a) ?? 0) + 1);
    }
    for (let i = 0; i < names.length; i += 1) for (let j = i + 1; j < names.length; j += 1) {
      const k = `${names[i]}\n${names[j]}`;
      const p = pair.get(k) ?? { w: 0, n: 0 };
      p.w += w;
      p.n += 1;
      pair.set(k, p);
    }
  }
  const coChange: HistoryData['coChange'] = {};
  for (const [k, p] of pair) {
    if (p.n < 2) continue; // a single shared commit is chance, not coupling
    const [a, b] = k.split('\n');
    for (const [x, y] of [[a, b], [b, a]]) {
      const confidence = p.w / (support.get(x) ?? 1);
      const lift = (p.w * total) / ((support.get(x) ?? 1) * (support.get(y) ?? 1));
      if (confidence < 0.2) continue;
      (coChange[x] ??= []).push({ file: y, confidence, lift, commits: p.n });
    }
  }
  for (const list of Object.values(coChange)) list.sort((p, q) => q.confidence - p.confidence || q.commits - p.commits || (p.file < q.file ? -1 : 1));
  return {
    commits: commits.length,
    head: commits[0]?.sha ?? '',
    coChange,
    churn: Object.fromEntries([...churn].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    fixes: Object.fromEntries([...fixes].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    fileCommits: Object.fromEntries([...count].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
  };
}

/** Commits that last touched each line of a range (git blame), for "earlier fixes in this function". */
export function blameCommits(dir: string, file: string, start: number, end: number): Set<string> {
  try {
    const out = execFileSync('git', ['-C', dir, 'blame', '-w', '--porcelain', '-L', `${start},${end}`, '--', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return new Set([...out.matchAll(/^([0-9a-f]{40}) \d+ \d+/gm)].map((m) => m[1]));
  } catch {
    return new Set();
  }
}
