import { isTestPath, type GraphNode, type Source } from '@codeatlas/core';
import { answer, choices, fileOf, isCode, Meter, resolve, RUN_EDGES, type Answer, type Ctx } from './symbols';
import { observed } from './observed';

export interface Commands {
  manager: 'npm' | 'pnpm' | 'yarn' | 'bun' | null;
  runner: 'vitest' | 'jest' | 'mocha' | 'pytest' | null;
  /** package.json scripts worth knowing, by role. */
  scripts: Partial<Record<'test' | 'build' | 'lint' | 'typecheck' | 'dev', string>>;
  /** Make targets named like a test or build step. */
  make: string[];
}

const parse = (source: Source, file: string): Record<string, unknown> | undefined => {
  try {
    const t = source.text(file);
    return t ? (JSON.parse(t) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** How this project builds and tests, read from the files that say so (package.json, lock files, pytest config, Makefile). */
export function projectCommands(source: Source, dir = ''): Commands {
  const at = (f: string): string => (dir ? `${dir}/${f}` : f);
  const pkg = parse(source, at('package.json')) ?? (dir ? parse(source, 'package.json') : undefined);
  const scripts = ((pkg?.scripts ?? {}) as Record<string, string>);
  const deps = { ...((pkg?.dependencies ?? {}) as object), ...((pkg?.devDependencies ?? {}) as object) } as Record<string, string>;
  const has = (f: string): boolean => source.text(f) !== undefined || source.text(at(f)) !== undefined;
  const manager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : has('package-lock.json') || pkg ? 'npm' : null;
  const python = ['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini', 'requirements.txt', 'requirements-dev.txt'].some((f) => /pytest/.test(source.text(f) ?? '') || (f === 'pytest.ini' && has(f)));
  const runner = deps.vitest ? 'vitest' : deps.jest ? 'jest' : deps.mocha ? 'mocha' : python ? 'pytest' : null;
  const pick = (...names: string[]): string | undefined => names.find((n) => scripts[n]);
  const role = (names: string[]): string | undefined => pick(...names);
  const out: Commands['scripts'] = {};
  for (const [r, names] of [['test', ['test']], ['build', ['build']], ['lint', ['lint']], ['typecheck', ['typecheck', 'tsc', 'check-types']], ['dev', ['dev', 'start']]] as const) {
    const n = role([...names]);
    if (n) out[r] = `${manager ?? 'npm'} ${n === 'test' || n === 'start' ? n : `run ${n}`}`;
  }
  const make = [...(source.text('Makefile') ?? '').matchAll(/^([a-zA-Z][\w-]*):/gm)].map((m) => m[1]).filter((t) => /^(test|check|build|lint|ci)/.test(t));
  return { manager, runner, scripts: out, make: [...new Set(make)] };
}

/** The command that runs just these test files, when the runner is known. */
export function runTests(cmds: Commands, files: string[]): string | undefined {
  if (files.length === 0) return undefined;
  const list = files.join(' ');
  if (cmds.runner === 'vitest') return `npx vitest run ${list}`;
  if (cmds.runner === 'jest') return `npx jest ${list}`;
  if (cmds.runner === 'mocha') return `npx mocha ${list}`;
  if (cmds.runner === 'pytest') return `pytest ${list}`;
  return undefined;
}

/** Test files whose code reaches any of these functions through calls, with how many of them each one reaches. */
export function testFilesReaching(ctx: Ctx, starts: GraphNode[], hops = 4): Map<string, number> {
  const reaching = new Map<string, number>();
  for (const s of starts) {
    const seen = new Set<string>();
    for (const r of ctx.index.reach(s.id, { direction: 'callers', kinds: RUN_EDGES, hops, passThrough: ['route'], cap: 3000 }).reached) {
      const f = fileOf(r.node);
      if (f && isTestPath(f) && !seen.has(f)) {
        seen.add(f);
        reaching.set(f, (reaching.get(f) ?? 0) + 1);
      }
    }
  }
  return reaching;
}

const stem = (file: string): string => (file.split('/').pop() ?? file).replace(/\.(test|spec)(?=\.)/, '').replace(/^test_/, '').replace(/_test(?=\.)/, '').replace(/\.[^.]+$/, '');

export type TestEvidence = 'ran' | 'calls' | 'imports' | 'name';

/**
 * The tests that belong with some code, with how each was found: test code reaches it through calls; a test imports its
 * file; or a test file is named after its file (`cart.ts` / `cart.test.ts`, `cart.py` / `test_cart.py`). The first two
 * are evidence from the code; the name match is a convention and is labelled as such.
 */
export function testsForNodes(ctx: Ctx, starts: GraphNode[], hops = 4): Map<string, TestEvidence> {
  const found = new Map<string, TestEvidence>();
  // Observed first: per-test coverage says which tests actually executed these lines.
  for (const n of starts) {
    const o = observed(ctx, n);
    if (o.status === 'ran') for (const test of o.tests) {
      const file = test.split('::')[0];
      if (ctx.index.byId.has(`file:${file}`)) found.set(file, 'ran');
    }
  }
  for (const f of testFilesReaching(ctx, starts, hops).keys()) if (!found.has(f)) found.set(f, 'calls');
  const files = new Set(starts.map((n) => fileOf(n)).filter((f): f is string => Boolean(f)));
  for (const file of files) {
    for (const e of ctx.index.inn.get(`file:${file}`) ?? []) {
      const f = e.kind === 'imports' ? e.from.replace(/^file:/, '') : '';
      if (f && isTestPath(f) && !found.has(f)) found.set(f, 'imports');
    }
  }
  const stems = new Set([...files].map(stem).filter((x) => x && x !== 'index' && x !== '__init__'));
  for (const n of ctx.index.graph.nodes) {
    if (n.kind === 'file' && isTestPath(n.name) && stems.has(stem(n.name)) && !found.has(n.name)) found.set(n.name, 'name');
  }
  return found;
}

/**
 * The tests that exercise a function or a file, found two ways: test code that reaches it through calls (and tests that
 * import its file), and test files named after it. Then the command to run just those, and the project's whole-suite command.
 */
export function testsFor(ctx: Ctx, query: string, hops = 4): Answer {
  const meter = new Meter(ctx);
  const asFile = ctx.index.byId.get(`file:${query.replace(/^\.\//, '')}`);
  const matches = asFile ? [asFile] : resolve(ctx, query);
  if (matches.length === 0) return answer(`Nothing named "${query}".`, meter);
  if (matches.length > 1) return answer(choices(ctx, query, matches), meter);
  const target = matches[0];
  const file = fileOf(target) ?? '';
  const starts: GraphNode[] = target.kind === 'file' ? ctx.index.graph.nodes.filter((n) => isCode(n) && n.loc!.file === file) : [target];

  const found = testsForNodes(ctx, starts, hops);
  const order = { ran: 0, calls: 1, imports: 2, name: 3 } as const;
  const all = [...found].sort((a, b) => order[a[1]] - order[b[1]] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
  const lines = [`Tests for ${target.name}${target.kind === 'file' ? '' : `  (${file})`}:`];
  const said = { ran: 'ran it [observed]', calls: 'calls it', imports: 'imports the file', name: 'named after it' } as const;
  for (const f of all) { meter.touch(f); lines.push(`  ${f}  (${said[found.get(f)!]})`); }
  if (all.length === 0) lines.push('  none found. No test code calls or imports it through links the scan can see, and no test file is named after it.');

  if (target.kind !== 'file') {
    const o = observed(ctx, target);
    if (o.status === 'never-ran') lines.push(`  [observed] the imported coverage shows it never ran: no test exercises it yet.`);
  }
  const cmds = projectCommands(ctx.source);
  const one = runTests(cmds, all.slice(0, 6));
  if (one) lines.push(`Run: ${one}`);
  if (cmds.scripts.test) lines.push(`Whole suite: ${cmds.scripts.test}`);
  return answer(lines.join('\n'), meter);
}
