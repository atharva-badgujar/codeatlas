// Builds what gets published: the dashboard, one bundled CLI file, and the Python helper.
//   packages/ui/dist/        the dashboard (vite)
//   dist/codeatlas.mjs       the whole CLI, with the workspace packages inlined
//   python/atlas_py.py       the Python analyzer helper, next to where the bundle looks for it
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

console.log('1/3 dashboard');
execFileSync(npm, ['run', 'build', '-w', '@codeatlas/ui', '--silent'], { cwd: root, stdio: 'inherit' });

console.log('2/3 command line');
rmSync(at('dist'), { recursive: true, force: true });
await build({
  entryPoints: [at('packages/cli/src/index.ts')],
  outfile: at('dist/codeatlas.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // Real dependencies: installed next to the bundle from package.json, not copied into it.
  external: ['ts-morph', '@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'zod'],
  // Some bundled packages (dagre) are CommonJS and call require().
  banner: { js: "import { createRequire as __codeatlasRequire } from 'node:module';\nconst require = __codeatlasRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});

console.log('3/3 python helper');
mkdirSync(at('python'), { recursive: true });
cpSync(at('packages/analyzer-py/python/atlas_py.py'), at('python/atlas_py.py'));
// The command is a link to this file for `npm link` and `npm install -g .`, so it must stay executable.
chmodSync(at('bin/codeatlas.mjs'), 0o755);
console.log('done');
