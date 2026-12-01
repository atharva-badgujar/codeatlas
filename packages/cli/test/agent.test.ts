import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let home = '';
const cli = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CODEATLAS_HOME: home, NO_COLOR: '1' } });

beforeAll(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-agent-test-')); });
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('codeatlas context (for agents that run shell commands)', () => {
  it('prints only the answer on stdout; the scan note goes to stderr', () => {
    const r = cli('context', 'symbol', 'createInvoice', '--project', fixture);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('11 | function createInvoice');
    expect(r.stdout).not.toContain('scanned');
    expect(r.stderr).toContain('scanned');
  });

  it('reuses the scan until a file changes', () => {
    const r = cli('context', 'outline', 'server/handlers.js', '--project', fixture);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('scanned');
    expect(r.stdout).toContain('function getInvoice(id)');
    expect(cli('context', 'map', '--project', fixture, '--fresh').stderr).toContain('scanned');
  });

  it('answers map, task, trace and impact', () => {
    expect(cli('context', 'map', '--project', fixture, '--budget', '400').stdout).toContain('server/handlers.js');
    expect(cli('context', 'task', 'fix', 'invoice', 'creation', '--project', fixture).stdout).toContain('Entry points guessed');
    expect(cli('context', 'trace', 'createInvoice', 'buildInvoice', '--project', fixture).stdout).toContain('→ buildInvoice');
    expect(cli('context', 'impact', 'buildInvoice', '--project', fixture).stdout).toContain('Direct callers');
  });

  it('explains bad use plainly', () => {
    expect(cli('context').stderr + cli('context').stdout).toContain('Usage: codeatlas context');
    const r = cli('context', 'symbol', '--project', fixture);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Usage: codeatlas context symbol <name>');
    expect(cli('context', 'map', '--budget', 'lots', '--project', fixture).stderr).toContain('--budget must be a positive whole number');
  });

  it('never writes into the project', () => {
    expect(fs.readdirSync(fixture)).not.toContain('fingerprint.txt');
  });
});

describe('codeatlas agent-setup', () => {
  it('prints the connection and the rules for every agent, without writing anything', () => {
    const r = cli('agent-setup', '--project', fixture);
    expect(r.status).toBe(0);
    for (const name of ['Claude Code', 'Codex', 'OpenCode', 'Antigravity', 'Cursor']) expect(r.stdout).toContain(name);
    expect(r.stdout).toContain('codeatlas_repo_map');
    expect(r.stdout).toContain('context impact');
    expect(r.stdout).toContain('--profile');
    expect(r.stdout).toContain('lean');
  });

  it('connects the small tool set unless asked for all of them', () => {
    expect(cli('agent-setup', '--agent', 'claude', '--project', fixture).stdout).toContain('--profile lean');
    expect(cli('agent-setup', '--agent', 'claude', '--profile', 'full', '--project', fixture).stdout).not.toContain('--profile');
    expect(cli('agent-setup', '--profile', 'tiny').stderr).toContain('--profile must be lean or full');
  });

  it('can be limited to one agent, and rejects an unknown one', () => {
    const r = cli('agent-setup', '--agent', 'cursor', '--project', fixture);
    expect(r.stdout).toContain('alwaysApply: true');
    expect(r.stdout).not.toContain('claude mcp add');
    expect(cli('agent-setup', '--agent', 'emacs').stderr).toContain('--agent must be one of');
  });
});

describe('codeatlas context verify', () => {
  let repo = '';
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-verify-test-'));
    git('init', '-q');
    put('package.json', JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2' } }));
    put('src/price.ts', 'export function price(id: number): number {\n  return id * 2;\n}\n');
    put('src/cart.ts', "import { price } from './price';\nexport function cartTotal(ids: number[]): number {\n  return ids.reduce((s, i) => s + price(i), 0);\n}\n");
    put('test/cart.test.ts', "import { cartTotal } from '../src/cart';\ntest('total', () => { cartTotal([1]); });\n");
    git('add', '.');
    git('commit', '-q', '-m', 'base');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('explains when there is nothing to compare', () => {
    const r = cli('context', 'verify', '--project', repo);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('nothing to compare');
  });

  it('after a signature change, lists the callers to update and the tests to run', () => {
    put('src/price.ts', 'export function price(id: number, currency: string): number {\n  return id * 2;\n}\n');
    const r = cli('context', 'verify', '--project', repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Signature changed. Check every caller');
    expect(r.stdout).toMatch(/price\(id: number\): number\s+→\s+function price\(id: number, currency: string\)|price\(id: number\)/);
    expect(r.stdout).toContain('cartTotal  src/cart.ts:3');
    expect(r.stdout).toContain('Run: npx vitest run test/cart.test.ts');
    expect(git('status', '--porcelain').stdout.trim()).toBe('M src/price.ts');
  });

  it('flags edits outside a recorded plan', () => {
    expect(cli('plan', 'add a currency to price', '--symbols', 'price', '--project', repo).stdout).toContain('Likely to need a look too');
    put('src/unrelated.ts', 'export const x = 1;\n');
    const r = cli('context', 'verify', '--project', repo);
    expect(r.stdout).toContain('Outside your plan');
    expect(r.stdout).toContain('src/unrelated.ts');
    expect(r.stdout).not.toMatch(/Outside your plan[\s\S]*src\/cart\.ts/);
    fs.rmSync(path.join(repo, 'src/unrelated.ts'));
  });

  it('answers usages and tests for the same repo', () => {
    expect(cli('context', 'usages', 'price', '--project', repo).stdout).toContain('src/cart.ts:3');
    expect(cli('context', 'tests', 'price', '--project', repo).stdout).toContain('test/cart.test.ts');
  });
});
