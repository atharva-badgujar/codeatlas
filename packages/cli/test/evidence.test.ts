import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../../../bin/codeatlas.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/fullstack', import.meta.url));
let home = '';
let copy = '';
const cli = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, CODEATLAS_HOME: home, NO_COLOR: '1' } });

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-evidence-test-'));
  copy = path.join(home, 'project');
  fs.cpSync(fixture, copy, { recursive: true });
  // As a CI report would have it: absolute paths from another machine. createInvoice (11-15) ran, getInvoice (7-9) did not.
  fs.writeFileSync(path.join(home, 'lcov.info'), 'SF:/ci/work/project/server/handlers.js\nDA:8,0\nDA:12,3\nDA:13,3\nDA:14,3\nend_of_record\nSF:/ci/work/project/vendor/x.js\nDA:1,1\nend_of_record\n');
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('codeatlas evidence', () => {
  it('imports coverage, matching CI paths to the project, and reports what it could not place', () => {
    const r = cli('evidence', 'import', path.join(home, 'lcov.info'), '--project', copy);
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toContain('Imported lcov coverage for 1 file');
    expect(r.stdout + r.stderr).toContain('could not be matched');
    expect(cli('evidence', 'status', '--project', copy).stdout + cli('evidence', 'status', '--project', copy).stderr).toContain('lcov coverage for 1 file');
  });

  it('labels what ran and what never ran as observed', () => {
    expect(cli('context', 'symbol', 'createInvoice', '--project', copy).stdout).toContain('Runtime [observed]: ran, 3 of 3 measured lines');
    expect(cli('context', 'symbol', 'getInvoice', '--project', copy).stdout).toContain('Runtime [observed]: never ran');
    expect(cli('context', 'flow', 'createInvoice', '--project', copy).stdout).toContain('✓ran');
  });

  it('stops trusting evidence once the file changes', () => {
    fs.appendFileSync(path.join(copy, 'server/handlers.js'), '\n// edited\n');
    expect(cli('context', 'symbol', 'createInvoice', '--project', copy).stdout).toContain('the file changed since the coverage was imported');
  });

  it('never writes into the project', () => {
    expect(fs.readdirSync(copy)).not.toContain('evidence.json');
    expect(cli('evidence', 'clear', '--project', copy).status).toBe(0);
  });
});
