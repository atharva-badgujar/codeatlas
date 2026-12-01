#!/usr/bin/env node
// Launcher. An installed package runs the bundled build in dist/; a source checkout runs the TypeScript through tsx,
// so edits take effect without a build.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(`codeatlas needs Node.js 20 or newer, and this is ${process.versions.node}. Get a current version at https://nodejs.org`);
  process.exit(1);
}

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const source = here('../packages/cli/src/index.ts');
const bundle = here('../dist/codeatlas.mjs');

if (!existsSync(source) && existsSync(bundle)) {
  await import(pathToFileURL(bundle).href);
} else {
  const tsx = import.meta.resolve('tsx');
  const child = spawn(process.execPath, ['--import', tsx, source, ...process.argv.slice(2)], { stdio: 'inherit' });
  // Stopping the launcher must also stop the viewer it started.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  child.on('error', (err) => {
    console.error(`could not start codeatlas: ${err.message}`);
    process.exit(1);
  });
}
