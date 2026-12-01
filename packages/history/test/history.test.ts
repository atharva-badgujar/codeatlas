import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blameCommits, mineHistory } from '../src/index';

let repo = '';
const DAY = 86400;
const git = (args: string[], time?: number) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...(time ? { GIT_AUTHOR_DATE: `${time} +0000`, GIT_COMMITTER_DATE: `${time} +0000` } : {}) },
  });
const commit = (files: string[], message: string, time: number) => {
  for (const f of files) fs.appendFileSync(path.join(repo, f), `${message}\n`);
  git(['add', '.']);
  git(['commit', '-q', '-m', message], time);
};

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-history-test-'));
  git(['init', '-q']);
  const t = 1_700_000_000;
  commit(['a.ts', 'b.ts'], 'add a and b', t);
  commit(['a.ts', 'b.ts'], 'extend a and b', t + DAY);
  commit(['a.ts', 'c.ts'], 'fix crash in c', t + 2 * DAY);
  commit(['b.ts'], 'touch b alone', t + 3 * DAY);
  commit(['a.ts', 'b.ts', 'c.ts'], 'change all three', t + 4 * DAY);
});
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('co-change mining', () => {
  // Without decay (huge half-life) the numbers can be checked by hand. Pair commits: 1, 2, 3, 5 (4 touches one file).
  const h = () => mineHistory(repo, { halfLifeDays: 1e9 });

  it('computes support, confidence and lift', () => {
    const a = Object.fromEntries(h().coChange['a.ts'].map((x) => [x.file, x]));
    expect(a['b.ts'].confidence).toBeCloseTo(3 / 4); // a in 4 pair commits, with b in 3
    expect(a['b.ts'].commits).toBe(3);
    expect(a['b.ts'].lift).toBeCloseTo((3 * 4) / (4 * 3));
    expect(a['c.ts'].confidence).toBeCloseTo(2 / 4);
    expect(h().coChange['b.ts'].find((x) => x.file === 'a.ts')!.confidence).toBeCloseTo(1);
  });

  it('ignores pairs seen in only one commit', () => {
    expect(h().coChange['b.ts'].some((x) => x.file === 'c.ts')).toBe(false);
  });

  it('records fixes and churn per file', () => {
    expect(h().fixes['c.ts'].map((f) => f.subject)).toEqual(['fix crash in c']);
    expect(h().fixes['b.ts']).toBeUndefined();
    expect(h().churn['b.ts']).toBeGreaterThan(h().churn['c.ts']);
    expect(h().commits).toBe(5);
  });

  it('weights recent commits more, measured from the newest commit, not from today', () => {
    const decayed = mineHistory(repo, { halfLifeDays: 1 });
    const flat = h();
    expect(decayed.coChange['a.ts'].find((x) => x.file === 'c.ts')!.confidence).toBeGreaterThan(flat.coChange['a.ts'].find((x) => x.file === 'c.ts')!.confidence);
    expect(JSON.stringify(mineHistory(repo, { halfLifeDays: 1 }))).toBe(JSON.stringify(decayed));
  });

  it('reads only up to a given commit', () => {
    const first = git(['rev-list', '--reverse', 'HEAD']).trim().split('\n')[1];
    expect(mineHistory(repo, { until: first }).commits).toBe(2);
  });

  it('finds the commits behind a line range', () => {
    const shas = blameCommits(repo, 'c.ts', 1, 1);
    expect(shas.size).toBe(1);
    const fix = git(['log', '--format=%H', '--grep', 'fix crash']).trim();
    expect([...shas][0]).toBe(fix);
  });
});
