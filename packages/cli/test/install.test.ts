import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let home = '';
let cache = '';
const run = (args: string[], input?: string, cwd?: string) =>
  spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8', input, cwd,
    env: { ...process.env, CODEATLAS_INSTALL_HOME: home, CODEATLAS_HOME: cache, CODEATLAS_CLAUDE_BIN: 'codeatlas-no-such-binary', NO_COLOR: '1' },
  });
const read = (f: string) => fs.readFileSync(path.join(home, f), 'utf8');

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-install-test-'));
  cache = path.join(home, 'cache');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "x"\n\n[mcp_servers.other]\ncommand = "other"\n');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ numStartups: 3, mcpServers: { other: { command: 'o' } } }));
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('codeatlas install', () => {
  it('shows what it would change and writes nothing on a dry run', () => {
    const r = run(['install', 'all', '--hooks', '--dry-run']);
    expect(r.status).toBe(0);
    for (const who of ['Claude Code', 'Codex', 'Cursor', 'GitHub Copilot', 'OpenCode']) expect(r.stdout).toContain(who);
    expect(fs.existsSync(path.join(home, '.claude', 'skills'))).toBe(false);
    expect(read('.codex/config.toml')).not.toContain('codeatlas');
  });

  it('installs the lean server, a skill and a session hook, keeping what was there', () => {
    expect(run(['install', 'all', '--hooks']).status).toBe(0);
    const claude = JSON.parse(read('.claude.json'));
    expect(claude.numStartups).toBe(3);
    expect(claude.mcpServers.other).toEqual({ command: 'o' });
    expect(claude.mcpServers.codeatlas.args.slice(-3)).toEqual(['mcp', '--profile', 'lean']);
    expect(read('.claude/skills/codeatlas/SKILL.md')).toMatch(/^---\nname: codeatlas\ndescription: /);
    expect(JSON.parse(read('.claude/settings.json')).hooks.SessionStart[0].hooks[0].command).toContain('hook session-start');
    const toml = read('.codex/config.toml');
    expect(toml).toContain('model = "x"');
    expect(toml).toContain('[mcp_servers.other]');
    expect(toml).toContain('[mcp_servers.codeatlas]');
    expect(JSON.parse(read('.cursor/mcp.json')).mcpServers.codeatlas).toBeDefined();
    expect(JSON.parse(read('.config/opencode/opencode.json')).mcp.codeatlas.type).toBe('local');
    expect(fs.existsSync(path.join(home, '.codex', 'config.toml.codeatlas-backup'))).toBe(true);
  });

  it('is idempotent: installing again does not duplicate anything', () => {
    run(['install', 'all', '--hooks']);
    expect(read('.codex/config.toml').match(/\[mcp_servers\.codeatlas\]/g)).toHaveLength(1);
    expect(JSON.parse(read('.claude/settings.json')).hooks.SessionStart).toHaveLength(1);
  });

  it('uninstall removes only what codeatlas added', () => {
    expect(run(['uninstall', 'all']).status).toBe(0);
    const claude = JSON.parse(read('.claude.json'));
    expect(claude.mcpServers).toEqual({ other: { command: 'o' } });
    expect(fs.existsSync(path.join(home, '.claude', 'skills', 'codeatlas'))).toBe(false);
    expect(read('.codex/config.toml')).not.toContain('codeatlas');
    expect(read('.codex/config.toml')).toContain('[mcp_servers.other]');
    expect(JSON.parse(read('.claude/settings.json')).hooks.SessionStart).toBeUndefined();
  });

  it('rejects an unknown agent', () => {
    expect(run(['install', 'emacs']).stderr).toContain('Unknown agent');
  });
});

describe('codeatlas hook session-start', () => {
  it('says nothing outside a git repository and never fails', () => {
    const r = run(['hook', 'session-start'], JSON.stringify({ cwd: home }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
  it('gives a one-line hint before the first scan, and the map once a scan is current', () => {
    const repo = path.join(home, 'repo');
    fs.cpSync(fixture, repo, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    expect(run(['hook', 'session-start'], JSON.stringify({ cwd: repo })).stdout).toContain('The first codeatlas tool call scans');
    run(['context', 'map', '--project', repo]);
    const r = run(['hook', 'session-start'], JSON.stringify({ cwd: repo }));
    expect(r.stdout).toContain('codeatlas repo map');
    expect(r.stdout).toContain('server/handlers.js');
  });
});
