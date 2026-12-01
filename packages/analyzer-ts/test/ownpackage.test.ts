import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeTs, ownPackagePaths } from '../src/index';

const make = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-ownpkg-test-'));
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return { dir, files: Object.keys(files).sort() };
};

describe("imports of the project's own packages by name", () => {
  it('maps a library name to its source, though package.json points at build output', () => {
    const { dir, files } = make({
      'package.json': JSON.stringify({ name: 'ky', exports: { types: './distribution/index.d.ts', default: './distribution/index.js' } }),
      'source/index.ts': "import { retry } from './core/retry.js';\nexport default function ky() { return retry(); }\n",
      'source/core/retry.ts': 'export function retry() { return 1; }\n',
      'test/main.ts': "import ky from 'ky';\nimport { retry } from 'ky/core/retry.js';\nexport function testIt() { ky(); retry(); }\n",
    });
    expect(ownPackagePaths(dir, files)).toEqual({ ky: [path.join(dir, 'source/index.ts')], 'ky/*': [path.join(dir, 'source', '*')] });
    const g = analyzeTs(dir, { files });
    fs.rmSync(dir, { recursive: true, force: true });
    const imports = g.edges.filter((e) => e.kind === 'imports' && e.from === 'file:test/main.ts').map((e) => e.to).sort();
    expect(imports).toEqual(['file:source/core/retry.ts', 'file:source/index.ts']);
    expect(g.edges.some((e) => e.kind === 'calls' && e.from.includes('testIt') && e.to.includes('source/index.ts'))).toBe(true);
  });

  it('links monorepo packages that import each other by name, without node_modules', () => {
    const { dir, files } = make({
      'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
      'packages/core/package.json': JSON.stringify({ name: '@acme/core', main: './dist/index.js' }),
      'packages/core/src/index.ts': 'export function add(a: number, b: number) { return a + b; }\n',
      'packages/app/package.json': JSON.stringify({ name: '@acme/app', main: './dist/index.js' }),
      'packages/app/src/index.ts': "import { add } from '@acme/core';\nexport function run() { return add(1, 2); }\n",
    });
    const g = analyzeTs(dir, { files });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(g.edges.some((e) => e.kind === 'imports' && e.from === 'file:packages/app/src/index.ts' && e.to === 'file:packages/core/src/index.ts')).toBe(true);
    expect(g.edges.some((e) => e.kind === 'calls' && e.from.includes('run') && e.to.includes('packages/core/src/index.ts'))).toBe(true);
  });
});
