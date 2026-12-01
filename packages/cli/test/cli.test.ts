import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { suggestRange } from '../../review/src/index';

// All repositories here are throwaway folders under the OS temp dir.
const PREFIX = 'codeatlas-cli-test-';
const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let root = '';
let repo = '';
let home = '';

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: gitEnv,
  });
const cli = (...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CODEATLAS_HOME: home, NO_COLOR: '1' } });

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  repo = path.join(root, 'repo');
  home = path.join(root, 'home');
  fs.cpSync(fixture, repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});

afterAll(() => {
  if (root.startsWith(os.tmpdir()) && path.basename(root).startsWith(PREFIX)) fs.rmSync(root, { recursive: true, force: true });
});

describe('suggestRange picks what to compare without being told', () => {
  it('uses the last commit when the tree is clean and we are on main', () => {
    fs.writeFileSync(path.join(repo, 'second.js'), 'function second() {\n  return 2;\n}\nmodule.exports = { second };\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'second');
    const r = suggestRange(repo);
    expect(r).toMatchObject({ base: 'HEAD~1', head: 'HEAD', description: 'the last commit' });
  });

  it('compares a feature branch with main from their merge-base', () => {
    const mainSha = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(repo, 'feature.js'), 'function feat() {\n  return 3;\n}\nmodule.exports = { feat };\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'feature work');
    const r = suggestRange(repo);
    expect(r.base).toBe(mainSha);
    expect(r.head).toBe('HEAD');
    expect(r.description).toContain('main');
  });

  it('prefers uncommitted changes over everything else', () => {
    fs.writeFileSync(path.join(repo, 'wip.js'), 'function wip() {\n  return 4;\n}\nmodule.exports = { wip };\n');
    const r = suggestRange(repo);
    expect(r).toMatchObject({ base: 'HEAD', head: 'WORKTREE' });
    fs.rmSync(path.join(repo, 'wip.js'));
  });

  it('explains itself when there is nothing to compare', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
    try {
      expect(() => suggestRange(empty)).toThrow(/not inside a git repository/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('codeatlas command line', () => {
  it('scan writes results to the cache folder, not into the project', () => {
    const before = fs.readdirSync(repo).sort();
    const r = cli('scan', repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Scanned');
    expect(r.stdout).toContain('Circular import');
    expect(fs.readdirSync(repo).sort()).toEqual(before);
    const written = fs.readdirSync(home, { recursive: true }).map(String);
    expect(written.some((f) => f.endsWith('graph.json'))).toBe(true);
    expect(git('status', '--porcelain').trim()).toBe('');
  });

  it('refuses to write results inside the project', () => {
    const r = cli('scan', repo, '--out', path.join(repo, 'out'));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Refusing to write results inside the project');
    expect(fs.existsSync(path.join(repo, 'out'))).toBe(false);
  });

  it('review with no flags reviews the uncommitted change and can gate on new findings', () => {
    fs.writeFileSync(path.join(repo, 'py/loop_a.py'), 'from .loop_b import b\n\n\ndef a():\n    return b()\n');
    fs.writeFileSync(path.join(repo, 'py/loop_b.py'), 'from .loop_a import a\n\n\ndef b():\n    return a()\n');
    try {
      const plain = cli('review', repo);
      expect(plain.status).toBe(0);
      expect(plain.stdout).toContain('uncommitted changes');
      expect(plain.stdout).toContain('Circular import: py/loop_a.py');
      expect(plain.stdout).toContain('review.md');

      const gated = cli('review', repo, '--fail-on', 'certain');
      expect(gated.status).toBe(1);
      expect(gated.stderr).toContain('new finding');
    } finally {
      fs.rmSync(path.join(repo, 'py/loop_a.py'));
      fs.rmSync(path.join(repo, 'py/loop_b.py'));
    }
  });

  it('gives a plain-language error for bad input', () => {
    const notADir = cli(path.join(root, 'nope'));
    expect(notADir.status).toBe(1);
    expect(notADir.stderr).toContain('is not a folder');
    const badFlag = cli('--bogus');
    expect(badFlag.status).toBe(1);
    expect(badFlag.stderr).toContain('codeatlas --help');
    expect(cli('--version').stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
