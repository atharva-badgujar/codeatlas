import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let home = '';

const cli = (...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CODEATLAS_HOME: home, NO_COLOR: '1' } });

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-diagram-test-'));
});
afterAll(() => {
  if (path.basename(home).startsWith('codeatlas-diagram-test-')) fs.rmSync(home, { recursive: true, force: true });
});

describe('the installed command', () => {
  // `npm link` and `npm install -g .` symlink the command to this file, so without the execute bit the shell says "Permission denied".
  it.skipIf(process.platform === 'win32')('is executable', () => {
    expect(() => fs.accessSync(bin, fs.constants.X_OK)).not.toThrow();
    expect(fs.readFileSync(bin, 'utf8').startsWith('#!/usr/bin/env node')).toBe(true);
  });
});

describe('codeatlas guides the person using it', () => {
  it('help starts with where to start, in plain words', () => {
    const r = cli('--help');
    expect(r.status).toBe(0);
    expect(r.stdout.indexOf('START HERE')).toBeLessThan(r.stdout.indexOf('MORE'));
    expect(r.stdout).toContain('codeatlas check');
    expect(r.stdout).toContain('code an AI just wrote');
  });

  it('suggests the command you probably meant', () => {
    const r = cli('chek');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Did you mean "codeatlas check"?');
    const none = cli('zzzzzzzz');
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('is not a command or a folder');
    expect(none.stderr).not.toContain('Did you mean');
  });

  it('after a scan, says what the project is made of', () => {
    const r = cli('scan', fixture);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\d+ parts: /);
    expect(r.stdout).toContain('server (server, 6 routes)');
    expect(r.stdout).toContain('client (client)');
    expect(r.stdout).toContain('talks to');
  });

  it('writes the architecture next to the scan, for the dashboard', () => {
    const arch = JSON.parse(fs.readFileSync(path.join(scanDir(), 'architecture.json'), 'utf8'));
    expect(arch.containers.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['client', 'server', 'py']));
  });
});

/** The results folder the previous scan wrote to (CODEATLAS_HOME holds one folder per project). */
function scanDir(): string {
  const projects = fs.readdirSync(home).filter((d) => fs.existsSync(path.join(home, d, 'scan', 'architecture.json')));
  return path.join(home, projects[0], 'scan');
}

describe('codeatlas diagram', () => {
  it('prints an SVG of the containers to stdout and nothing else', () => {
    const r = cli('diagram', fixture);
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith('<svg ')).toBe(true);
    expect(r.stdout).toContain('client');
    expect(r.stdout).toContain('server');
  });

  it('prints Mermaid on request', () => {
    const r = cli('diagram', fixture, '--format', 'mermaid');
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith('flowchart LR')).toBe(true);
  });

  it('opens up one container as components', () => {
    const r = cli('diagram', fixture, '--view', 'components', '--container', 'client', '--format', 'mermaid');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('deferred');
  });

  it('follows one route as a sequence, matching by name', () => {
    const r = cli('diagram', fixture, '--view', 'flow', '--route', 'GET /api/invoices', '--format', 'mermaid');
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith('sequenceDiagram')).toBe(true);
  });

  it('maps the calls around a function and the imports around a file', () => {
    const calls = cli('diagram', fixture, '--view', 'calls', '--function', 'createInvoice', '--format', 'mermaid');
    expect(calls.status).toBe(0);
    expect(calls.stdout.startsWith('flowchart')).toBe(true);
    expect(calls.stdout).toContain('buildInvoice');
    const imports = cli('diagram', fixture, '--view', 'imports', '--file', 'client/src/loadtime/x.ts', '--direction', 'callees', '--format', 'mermaid');
    expect(imports.status).toBe(0);
    expect(imports.stdout).toContain('y.ts');
  });

  it('lists the most connected functions when the map needs one', () => {
    const r = cli('diagram', fixture, '--view', 'calls');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('needs --function');
    expect(cli('diagram', fixture, '--direction', 'sideways').stderr).toContain('--direction must be');
  });

  it('says what to pass when the view needs more', () => {
    const noContainer = cli('diagram', fixture, '--view', 'components');
    expect(noContainer.status).toBe(1);
    expect(noContainer.stderr).toContain('needs --container');
    expect(noContainer.stderr).toContain('server');
    const noRoute = cli('diagram', fixture, '--view', 'flow');
    expect(noRoute.status).toBe(1);
    expect(noRoute.stderr).toContain('needs --route');
    expect(noRoute.stderr).toContain('GET /api/invoices');
  });

  it('rejects unknown options with a plain message', () => {
    expect(cli('diagram', fixture, '--format', 'png').stderr).toContain('--format must be');
    expect(cli('diagram', fixture, '--view', 'nope').stderr).toContain('--view must be');
  });

  it('writes a Markdown architecture document to a file outside the project', () => {
    const out = path.join(home, 'docs', 'ARCHITECTURE.md');
    const r = cli('diagram', fixture, '--format', 'md', '--out', out);
    expect(r.status).toBe(0);
    const md = fs.readFileSync(out, 'utf8');
    expect(md).toContain('## Containers');
    expect(md).toContain('```mermaid');
  });

  it('never writes inside the project it is drawing', () => {
    const inside = path.join(fixture, 'should-not-exist.svg');
    const r = cli('diagram', fixture, '--out', inside);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Refusing to write inside the project');
    expect(fs.existsSync(inside)).toBe(false);
  });
});
