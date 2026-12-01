import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { severityRank, type Finding } from '@codeatlas/core';
import {
  type Architecture,
  callMapDiagram,
  componentsDiagram,
  containersDiagram,
  flowchartDiagram,
  deriveArchitecture,
  flowDiagram,
  importMapDiagram,
  listFiles,
  listFunctions,
  listRoutes,
  renderMarkdown,
  renderMermaid,
  renderSvg,
  type Diagram,
} from '@codeatlas/architecture';
import { fsSource, scanRepo, type ScanResult } from '@codeatlas/engine';
import { reviewRepo, suggestRange, WORKTREE } from '@codeatlas/review';
import { AGENTS, rulesFor, type AgentId } from './agents';
import { cachedScan, contextExtras, loadOrScan } from './cache';
import { installChanges, uninstallChanges, type Change } from './install';
import { parseCoverage, toEvidence } from '@codeatlas/runtime';
import { mcpConfigs, startMcp } from './mcp';
import { apiSurface, contextPack, zoom, dataReport, flowReport, knowledgeReport, makeNote, planReport, riskReport, controlFlow, resolve as resolveSymbol, impact, makeCtx, outline, readSymbol, repoMap, testsFor, tracePath, usages } from '@codeatlas/context';
import { verifyEdit } from './verify';
import { addNote, allKnowledge, savePlan } from './memory';
import { commitTasks, fixtureTasks, formatReport, fused, grepRead, keyword, lexical, packer, packerHistory, runBench } from '@codeatlas/bench';
import { isInside, workDir } from './paths';
import { readTriage, writeScan } from './results';
import { buildSnapshot, inlineViewer } from './export';
import { REPO_ROOT, UI_DIR, ensureUi, serve } from './serve';
import { bold, cyan, dim, fail, note, ok, plural, seconds, warn, yellow } from './term';

const VERSION = '0.1.0';

const HELP = `${bold('codeatlas')} ${dim(VERSION)}  see how your code fits together. Local, read-only, no AI.

${bold('START HERE')}
  codeatlas                  Scan this folder and open the dashboard: how it fits together, what happens, what to fix
  codeatlas check            See what a change did, such as code an AI just wrote: what it touches and what it may have broken

${bold('MORE')}
  codeatlas diagram          Draw the architecture, one part of it, or one request flow (SVG, Mermaid or a Markdown document)
  codeatlas review           The same check as a pull-request review: Markdown you can paste, and a CI gate
  codeatlas export           Save the whole dashboard as one .html file anyone can open and click through, with no install
  codeatlas scan             Scan only and write JSON files             ${dim('(for scripts and CI)')}
  codeatlas view [folder]    Re-open the dashboard for an earlier scan or review
  codeatlas context <what>   Short, budgeted answers about the code for an AI agent or a script: map, outline, symbol, task, trace, impact
  codeatlas plan "<goal>" [--files a,b] [--symbols f,g]   Record what you are about to change; verify then flags edits outside it
  codeatlas note "<text>" --evidence <file:line,...>      Record something learned about the code (goes stale when that code changes)
  codeatlas evidence import <file>   Import test coverage (Istanbul/c8, lcov, coverage.py JSON) so answers say what really ran
  codeatlas bench [folder]   Measure how well codeatlas finds the code a task needs, using the repository's own commits as tasks
  codeatlas install [agent]  Connect codeatlas to Claude Code (default), Codex, Cursor, Copilot or OpenCode: user-level config, never in a project
                             --hooks adds a session-start repo map for Claude Code; --dry-run shows the changes only; uninstall reverses them
  codeatlas agent-setup      Print how to connect Claude Code, Codex, OpenCode, Antigravity or Cursor, and the rules to give it
  codeatlas mcp              Let an AI agent (Claude Code, Codex, OpenCode, Cursor…) read findings and check its own work
  codeatlas mcp --profile lean   Only the 8 tools a coding agent needs (smaller tool list = fewer tokens every turn); the default is full
  codeatlas mcp --print-config   Show the setup line or file for each agent
  codeatlas doctor           Check this machine is ready

Every command takes an optional folder; the default is the current one.

${bold('OPTIONS')}
  --port <n>        viewer port (default 4173; the next free one is used if taken)
  --no-open         do not open the browser automatically
  --out <folder>    where to write results (default: a per-project folder in ~/.cache/codeatlas)

${bold('DIAGRAM OPTIONS')}
  --view <name>     containers (default) | components | flow | calls | imports | flowchart
  --container <c>   which container to open up (for --view components)
  --route <r>       which route to follow, e.g. "GET /api/items" (for --view flow)
  --function <f>    the function to map: what it calls and what calls it (for --view calls), or to chart (for --view flowchart)
  --file <p>        the file to map: what it imports and what imports it (for --view imports)
  --direction <d>   both (default) | callees | callers   (for --view calls and imports)
  --format <f>      svg (default) | mermaid | md   (md writes a whole architecture document and ignores --view)
  --theme <t>       auto (default) | light | dark  (SVG only)
  --out <file>      write to a file instead of printing (never inside the project)

${bold('CONTEXT OPTIONS')}   ${dim('codeatlas context map|outline|symbol|task|trace|impact|usages|tests|api|verify ...')}
  map [--focus <dir|file|function>] [--budget <tokens>]   ranked outline of the project (default 1500 tokens)
  zoom [area|file|function]               areas of code that work together, then drill down one level at a time
  outline <file>                          every function in a file with its signature, lines and callers
  symbol <name> [--lines 10-40] [--bare] [--skeleton]  one function's code (or its skeleton) plus what it calls and who calls it
  task "<words>" [--budget <tokens>]      starting code for a task, entry points found by keyword (default 4000)
  trace <from> <to>                       the call chain from one function to another
  impact <name> [--depth <n>]             what changing or deleting it can break
  usages <name|file>                      every call site or importer, with the line of code
  tests <name|file>                       which tests cover it, and the command to run them
  api [route]                             HTTP routes with handlers and the client calls that reach them
  flow <function>                         its control flow: decisions, loops and exits, without reading it
  risk                                    hotspots: complicated files that change often (git history)
  data [table]                            tables and collections, and the code that reads, writes or deletes them
  knowledge <file|function|topic>         decisions, owners, READMEs, TODO/FIXME markers and notes about it
  verify [--base <ref>] [--head <ref>]    after an edit: new problems, callers to update, tests to run
  --project <dir>   the project (default: the current folder)      --fresh   rescan even if nothing changed

${bold('AGENT SETUP OPTIONS')}
  --agent <name>    claude | codex | opencode | antigravity | cursor | all (default all)
  --profile <p>     lean (default here: 8 tools) | full (all 21, including findings triage)

${bold('EXPORT OPTIONS')}
  --out <file>      where to write the .html file (never inside the project)
  --no-source       leave the source code out: the file then shows structure only
  --review          export the last "codeatlas check/review" instead of a fresh scan

${bold('REVIEW OPTIONS')}
  --base <ref>      compare against this commit/branch (default: chosen for you, see below)
  --head <ref>      compare this commit, or WORKTREE for uncommitted changes
  --fail-on <level> exit with code 1 if the change adds a finding at this level or worse:
                    certain | likely | possible | none (default none)
  --open            open the viewer after the review

Without --base/--head, "review" picks: your uncommitted changes, else this branch vs main/master,
else the last commit. Nothing is ever written into your project.`;

const options = {
  port: { type: 'string' },
  out: { type: 'string' },
  base: { type: 'string' },
  head: { type: 'string' },
  'fail-on': { type: 'string' },
  view: { type: 'string' },
  container: { type: 'string' },
  route: { type: 'string' },
  function: { type: 'string' },
  file: { type: 'string' },
  direction: { type: 'string' },
  format: { type: 'string' },
  theme: { type: 'string' },
  open: { type: 'boolean' },
  'no-open': { type: 'boolean' },
  'no-source': { type: 'boolean' },
  project: { type: 'string' },
  budget: { type: 'string' },
  focus: { type: 'string' },
  lines: { type: 'string' },
  depth: { type: 'string' },
  agent: { type: 'string' },
  profile: { type: 'string' },
  fresh: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  hooks: { type: 'boolean' },
  commits: { type: 'string' },
  bare: { type: 'boolean' },
  files: { type: 'string' },
  symbols: { type: 'string' },
  evidence: { type: 'string' },
  skeleton: { type: 'boolean' },
  review: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  'print-config': { type: 'boolean' },
  version: { type: 'boolean', short: 'v' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>['values'];

function resolveDir(arg: string | undefined): string {
  const dir = path.resolve(arg ?? '.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`"${arg}" is not a folder.`);
  return dir;
}

function resolveOut(dir: string, kind: 'scan' | 'review', values: Values): string {
  const out = path.resolve(values.out ?? workDir(dir, kind));
  // Results must never land inside the project being analysed.
  if (isInside(dir, out)) fail(`Refusing to write results inside the project (${out}). Choose another --out.`);
  return out;
}

const port = (values: Values): number => {
  const n = Number(values.port ?? 4173);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fail(`"${values.port}" is not a valid port.`);
};

const KIND_WORDS: Record<string, string> = {
  'import-cycle': 'circular import',
  'duplicate-code': 'duplicate function',
  'unused-function': 'possibly unused function',
  'unmatched-endpoint': 'client call with no route',
  'auth-issue': 'login or access problem',
};

function printFindings(findings: Finding[], limit = 5): void {
  if (findings.length === 0) return ok('No findings.');
  // Most important first, so the few lines shown are the ones worth reading (retired-folder leftovers come last).
  const confirmed = findings.filter((f) => f.certainty !== 'possible').sort((a, b) => severityRank(a) - severityRank(b));
  const hints = findings.length - confirmed.length;
  if (confirmed.length === 0) {
    ok('No confirmed problems.');
  } else {
    const kinds = Object.entries(
      confirmed.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.kind]: (acc[f.kind] ?? 0) + 1 }), {}),
    );
    console.log(`  ${kinds.map(([k, n]) => plural(n, KIND_WORDS[k] ?? k)).join(' · ')}`);
    for (const f of confirmed.slice(0, limit)) {
      const where = f.evidence[0] ? dim(`  ${f.evidence[0].file}:${f.evidence[0].startLine}`) : '';
      console.log(`  ${f.certainty === 'certain' ? yellow('●') : '○'} ${f.title}${where}`);
    }
    if (confirmed.length > limit) note(`${confirmed.length - limit} more confirmed findings in the viewer`);
  }
  if (hints > 0) note(`${plural(hints, 'hint')} (marked "possible", worth a look but not proof) in the viewer`);
}

/** What the project is made of, in a line or two: the parts, which ones serve requests, and what lies outside. */
function printStructure(arch: Architecture): void {
  if (arch.containers.length === 0) return;
  const label = (c: Architecture['containers'][number]): string =>
    c.kind === 'backend' ? `${c.name} (server, ${plural(c.routes, 'route')})` : c.kind === 'client' ? `${c.name} (client)` : c.name;
  const shown = arch.containers.slice(0, 6).map(label).join(' · ');
  note(`${plural(arch.containers.length, 'part')}: ${shown}${arch.containers.length > 6 ? ` · +${arch.containers.length - 6} more` : ''}`);
  if (arch.externals.length > 0) note(`talks to ${arch.externals.map((x) => x.name).join(', ')}`);
}

/** `codeatlas [dir]`: scan, summarise, open the viewer. */
function openCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const out = resolveOut(dir, 'scan', values);
  console.log(`${bold('codeatlas')} ${dim(dir)}`);
  const started = Date.now();
  console.log(dim('Scanning…'));
  const result = scanRepo(dir);
  const arch = writeScan(out, dir, result);
  const s = result.stats;
  if (s.files === 0) warn('No TypeScript, JavaScript or Python files found here. Is this the right folder?');
  ok(`Scanned ${plural(s.files, 'file')} in ${seconds(started)}`);
  printStructure(arch);
  note(`${plural(s.functions, 'function')} · ${plural(s.routes, 'route')} · ${plural(s.endpoints, 'client call')}`);
  for (const w of result.warnings) warn(w);
  printFindings(result.findings);
  note('After an AI changes your code, run: codeatlas check');
  serve(out, { port: port(values), open: !values['no-open'], onPath: launchCommand()[0] === 'codeatlas' });
}

/** `codeatlas scan [dir]`: scan only. */
function scanCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const out = resolveOut(dir, 'scan', values);
  const started = Date.now();
  const result = scanRepo(dir);
  const arch = writeScan(out, dir, result);
  ok(`Scanned ${plural(result.stats.files, 'file')} in ${seconds(started)}`);
  printStructure(arch);
  for (const w of result.warnings) warn(w);
  printFindings(result.findings);
  note(`Results: ${out}`);
  note(`View them with: codeatlas view ${out}`);
}

/**
 * `codeatlas check [dir]`: what did the latest change do? This is `review` with the dashboard opened afterwards
 * when someone is at a terminal; in scripts it only prints, so it never hangs a pipeline.
 */
function checkCommand(dirArg: string | undefined, values: Values): void {
  reviewCommand(dirArg, { ...values, open: values.open ?? process.stdout.isTTY === true });
}

/** `codeatlas review [dir]`: structural review of a change. */
function reviewCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const out = resolveOut(dir, 'review', values);
  const failOn = values['fail-on'] ?? 'none';
  if (!['certain', 'likely', 'possible', 'none'].includes(failOn)) fail('--fail-on must be certain, likely, possible or none.');

  let base = values.base;
  let head = values.head;
  let description = `${base ?? ''} → ${head ?? 'HEAD'}`;
  if (!base) {
    try {
      const range = suggestRange(dir);
      base = range.base;
      head = head ?? range.head;
      description = range.description;
    } catch (err) {
      return fail(`${(err as Error).message}. Pass --base <ref> to choose what to compare.`);
    }
  }

  console.log(`${bold('codeatlas review')} ${dim(dir)}`);
  note(`Comparing ${description}`);
  const started = Date.now();
  let result: ReturnType<typeof reviewRepo>;
  try {
    result = reviewRepo({ dir, base, head, outDir: out });
  } catch (err) {
    return fail((err as Error).message);
  }
  const { review, markdown, headScan, headRoot, runDir } = result;
  writeScan(out, headRoot, headScan, dir); // clears any stale review first, so write the review after it
  fs.writeFileSync(path.join(out, 'review.json'), JSON.stringify(review, null, 2));
  fs.writeFileSync(path.join(out, 'review.md'), markdown);

  const s = review.summary;
  ok(`Reviewed in ${seconds(started)}: ${plural(s.filesChanged, 'file')} changed`);
  note(
    `functions +${s.functionsAdded} ~${s.functionsModified} −${s.functionsRemoved} · routes +${s.routesAdded} −${s.routesRemoved} · ` +
      `${plural(s.newFindings, 'new finding')} · ${s.resolvedFindings} resolved`,
  );
  for (const f of review.newFindings.slice(0, 5)) console.log(`  ${f.certainty === 'certain' ? yellow('●') : '○'} ${f.title}`);
  for (const c of review.comments.filter((x) => x.severity === 'high').slice(0, 3)) {
    console.log(`  ${yellow('●')} ${c.title} ${dim(`${c.file}:${c.line}`)}`);
  }
  console.log(`\n${bold('Review')}  ${cyan(path.join(out, 'review.md'))}   ${dim('(paste it into a pull request)')}`);
  note(`Exported sources of both states: ${runDir} (safe to delete when you are done)`);

  const rank = { certain: 0, likely: 1, possible: 2 } as const;
  if (failOn !== 'none') {
    const blocking = review.newFindings.filter((f) => rank[f.certainty] <= rank[failOn as keyof typeof rank]);
    if (blocking.length > 0) fail(`${plural(blocking.length, 'new finding')} at "${failOn}" or worse.`);
  }
  if (values.open) serve(out, { port: port(values), open: !values['no-open'], onPath: launchCommand()[0] === 'codeatlas' });
  else note(`Open the visual version with: codeatlas view ${out}`);
}

/** `codeatlas export [dir]`: the dashboard as one self-contained HTML file for people who do not have the code or codeatlas. */
function exportCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const name = path.basename(dir) || 'project';
  const target = path.resolve(values.out ?? path.join(path.dirname(workDir(dir, 'scan')), `${name}-codeatlas.html`));
  if (isInside(dir, target)) return fail(`Refusing to write inside the project (${target}). Choose another --out.`);
  if (!ensureUi()) return fail('The viewer could not be built. Run: npm run build -w @codeatlas/ui');

  let results: string;
  if (values.review) {
    results = workDir(dir, 'review');
    if (!fs.existsSync(path.join(results, 'review.json'))) return fail('No review to export yet. Run "codeatlas check" first.');
  } else {
    results = workDir(dir, 'scan');
    const started = Date.now();
    console.error(dim('Scanning…'));
    const result = scanRepo(dir);
    writeScan(results, dir, result);
    console.error(dim(`Scanned ${plural(result.stats.files, 'file')} in ${seconds(started)}`));
  }

  const includeSource = !values['no-source'];
  let built: ReturnType<typeof buildSnapshot>;
  try {
    built = buildSnapshot(results, { includeSource });
  } catch (err) {
    return fail((err as Error).message);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const html = inlineViewer(UI_DIR, built.snapshot);
  fs.writeFileSync(target, html);
  ok(`Wrote ${target} ${dim(`(${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB)`)}`);
  if (includeSource) {
    warn(`It contains the text of ${plural(built.sourceFiles, 'source file')}. Anyone you send it to can read them. Use --no-source to share structure only.`);
    if (built.skipped.length) note(`${plural(built.skipped.length, 'file')} too large or unreadable, left out: ${built.skipped.slice(0, 3).join(', ')}${built.skipped.length > 3 ? '…' : ''}`);
  } else note('Structure only: names, files, routes, connections and issues. No source code.');
  note('Open it in any browser, or put it on any static site. It does not need codeatlas, the code or a network.');
}

const CONTEXT_USAGE = `Usage: codeatlas context <what> [options]
  map [--focus <dir|file|function>] [--budget <tokens>]
  zoom [area|file|function]
  outline <file>
  symbol <name> [--lines 10-40] [--bare]
  task "<what you want to do, in words>" [--budget <tokens>]
  trace <from> <to>
  impact <name> [--depth <n>]
  usages <name|file>
  tests <name|file>
  api [route]
  flow <function>
  risk
  data [table]
  knowledge <file|function|topic>
  verify [--base <ref>] [--head <ref>]
Add --project <dir> to ask about another folder.`;

const intOption = (raw: string | undefined, name: string): number | undefined => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fail(`--${name} must be a positive whole number.`);
};

/** `codeatlas context ...`: the same short answers the MCP tools give, for agents and scripts that run shell commands. stdout is the answer only. */
function contextCommand(rest: string[], values: Values): void {
  const [what, ...args] = rest;
  const need = (n: number, usage: string): void => {
    if (args.length < n) fail(`Missing argument. Usage: codeatlas context ${usage}`);
  };
  if (!what || !['map', 'outline', 'symbol', 'task', 'trace', 'impact', 'usages', 'tests', 'api', 'verify', 'flow', 'risk', 'data', 'knowledge', 'zoom'].includes(what)) return fail(what ? `"${what}" is not something codeatlas context can answer.\n${CONTEXT_USAGE}` : CONTEXT_USAGE);
  const budget = intOption(values.budget, 'budget');
  const depth = intOption(values.depth, 'depth');
  let range: [number, number] | undefined;
  if (values.lines) {
    const m = /^(\d+)-(\d+)$/.exec(values.lines);
    if (!m) return fail('--lines must look like 10-40.');
    range = [Number(m[1]), Number(m[2])];
  }
  const project = resolveDir(values.project);
  if (what === 'verify') {
    try {
      console.log(verifyEdit(project, workDir(project, 'review'), { base: values.base, head: values.head }).text);
    } catch (err) {
      fail(`Verify failed: ${(err as Error).message}`);
    }
    return;
  }
  const started = Date.now();
  const { result, cached } = loadOrScan(project, workDir(project, 'scan'), VERSION, { fresh: values.fresh });
  if (!cached) console.error(dim(`(scanned ${plural(result.stats.files, 'file')} in ${seconds(started)}; later calls reuse it until a file changes)`));
  const ctx = makeCtx(result.graph, fsSource(project), contextExtras(project, workDir(project, 'scan')));
  let reply;
  if (what === 'map') reply = repoMap(ctx, { budget, focus: values.focus });
  else if (what === 'outline') { need(1, 'outline <file>'); reply = outline(ctx, args[0].replace(/^\.\//, '')); }
  else if (what === 'symbol') { need(1, 'symbol <name>'); reply = readSymbol(ctx, args[0], { lines: range, bare: values.bare, mode: values.skeleton ? 'skeleton' : 'full' }); }
  else if (what === 'task') { need(1, 'task "<words>"'); reply = contextPack(ctx, { task: args.join(' '), budget }); }
  else if (what === 'trace') { need(2, 'trace <from> <to>'); reply = tracePath(ctx, args[0], args[1]); }
  else if (what === 'usages') { need(1, 'usages <name|file>'); reply = usages(ctx, args[0]); }
  else if (what === 'tests') { need(1, 'tests <name|file>'); reply = testsFor(ctx, args[0]); }
  else if (what === 'api') reply = apiSurface(ctx, args.join(' ') || undefined);
  else if (what === 'flow') { need(1, 'flow <function>'); reply = flowReport(ctx, args[0]); }
  else if (what === 'risk') reply = riskReport(ctx);
  else if (what === 'zoom') reply = zoom(ctx, args[0]);
  else if (what === 'data') reply = dataReport(ctx, args.join(' ') || undefined);
  else if (what === 'knowledge') { need(1, 'knowledge <file|function|topic>'); reply = knowledgeReport(ctx, allKnowledge(project, ctx), args.join(' ')); }
  else { need(1, 'impact <name>'); reply = impact(ctx, args[0], depth); }
  console.log(reply.text);
}

/**
 * `codeatlas bench [dir]`: how well each way of finding code does on this repository. Tasks come from the folder's
 * TASKS.json (hand-written) and from its git history (commit message = task, changed functions = answer).
 */
function benchCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const commits = intOption(values.commits, 'commits') ?? 20;
  const work = workDir(dir, 'review');
  console.error(dim(`Building tasks from ${plural(commits, 'commit')}; each one scans the code before and after, so this takes a while…`));
  const started = Date.now();
  const tasks = fixtureTasks(dir);
  let skipped = 0;
  try {
    const mined = commitTasks(dir, { limit: commits, workDir: work });
    tasks.push(...mined.tasks);
    skipped = mined.skipped;
  } catch (err) {
    warn(`No tasks from history: ${(err as Error).message.split('\n')[0]}`);
  }
  if (tasks.length === 0) return fail('No tasks: this folder has no TASKS.json and no usable commits (they need a message of three words or more and change 1-15 functions).');
  console.error(dim(`${plural(tasks.length, 'task')} (${skipped} commits skipped) in ${seconds(started)}`));
  console.log(formatReport(runBench(tasks, [grepRead, keyword, lexical, fused, packer, packerHistory])));
}

const AGENT_IDS = ['claude', 'codex', 'cursor', 'copilot', 'opencode', 'all'];

/** `codeatlas install [agent...]` / `uninstall`: user-level agent configuration, listed before it is written. */
function installCommand(kind: 'install' | 'uninstall', agents: string[], values: Values): void {
  const wanted = agents.length ? agents : ['claude'];
  const bad = wanted.filter((a) => !AGENT_IDS.includes(a));
  if (bad.length) return fail(`Unknown agent: ${bad.join(', ')}. Choose from ${AGENT_IDS.join(', ')}. (Antigravity: run "codeatlas agent-setup --agent antigravity" and paste the config.)`);
  const changes: Change[] = kind === 'install' ? installChanges(wanted, launchCommand(), { hooks: values.hooks }) : uninstallChanges(wanted);
  if (changes.length === 0) return note(kind === 'install' ? 'Nothing to do.' : 'Nothing of codeatlas is installed for those agents.');
  console.log(`${bold(values['dry-run'] ? 'Would change' : kind === 'install' ? 'Installing' : 'Removing')} ${dim('(user-level configuration only; no project is touched)')}`);
  for (const c of changes) console.log(`  ${c.agent}: ${c.action} ${c.file}\n    ${dim(c.detail)}`);
  if (values['dry-run']) return note('Dry run: nothing was written. Run again without --dry-run to apply.');
  for (const c of changes) {
    try {
      c.apply();
    } catch (err) {
      return fail(`${c.agent}: ${(err as Error).message}`);
    }
  }
  if (kind === 'install') {
    ok('Done. Restart the agent so it picks up the new tools.');
    note('Each changed file was backed up once as <file>.codeatlas-backup. "codeatlas uninstall" removes everything codeatlas added.');
    if (!values.hooks && wanted.some((a) => a === 'claude' || a === 'all')) note('Add --hooks to give every Claude Code session a short repo map at the start.');
  } else ok('Removed.');
}

/**
 * `codeatlas hook session-start`: run by the agent at the start of a session. Prints a short repo map when a current
 * scan exists, else one line about the tools. Never scans (sessions must start at once) and never fails the session.
 */
function hookCommand(which: string | undefined): void {
  if (which !== 'session-start') return;
  try {
    let cwd = process.cwd();
    try {
      const input = fs.readFileSync(0, 'utf8');
      const parsed = input.trim() ? (JSON.parse(input) as { cwd?: string }) : {};
      if (parsed.cwd) cwd = parsed.cwd;
    } catch {
      /* no input */
    }
    const top = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    if (top.status !== 0) return;
    const project = top.stdout.trim();
    const scan = cachedScan(project, workDir(project, 'scan'), VERSION);
    if (!scan) {
      console.log('codeatlas is connected (code map, impact, tests, verify). The first codeatlas tool call scans this repository; after that, answers are instant.');
      return;
    }
    console.log(`codeatlas repo map (use codeatlas tools before grep or reading whole files):\n${repoMap(makeCtx(scan.graph, fsSource(project)), { budget: 600 }).text}`);
  } catch {
    /* a hook must never break the session */
  }
}

/** `codeatlas plan "<goal>"` and `codeatlas note "<text>"`: the shell form of codeatlas_plan and codeatlas_note. */
function memoryCommand(kind: 'plan' | 'note', text: string, values: Values): void {
  if (!text.trim()) return fail(kind === 'plan' ? 'Usage: codeatlas plan "<goal>" [--files a.ts,b.ts] [--symbols fn1,fn2]' : 'Usage: codeatlas note "<text>" --evidence path/to/file.ts:12[,more]');
  const project = resolveDir(values.project);
  const out = workDir(project, 'scan');
  const { result } = loadOrScan(project, out, VERSION);
  const ctx = makeCtx(result.graph, fsSource(project), contextExtras(project, out));
  const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (kind === 'plan') {
    const plan = { goal: text, files: list(values.files), symbols: list(values.symbols) };
    savePlan(project, plan);
    console.log(planReport(ctx, plan).text);
    return;
  }
  const note = makeNote(ctx, text, list(values.evidence), 'person');
  if (typeof note === 'string') return fail(note);
  ok(`Noted (${addNote(project, note)} notes). Find it with: codeatlas context knowledge <topic>`);
}

/**
 * `codeatlas evidence import <file>` | `status` | `clear`: runtime evidence from test coverage. Answers then say what ran
 * [observed] rather than only what could run [static]. Stored beside the results; the project is not touched.
 */
function evidenceCommand(rest: string[], values: Values): void {
  const [what, file] = rest;
  const project = resolveDir(values.project);
  const out = workDir(project, 'scan');
  const target = path.join(out, 'evidence.json');
  if (what === 'clear') {
    fs.rmSync(target, { force: true });
    return ok('Coverage evidence removed.');
  }
  if (what === 'status') {
    if (!fs.existsSync(target)) return note('No coverage imported. Run your tests with coverage, then: codeatlas evidence import <coverage file>');
    const ev = JSON.parse(fs.readFileSync(target, 'utf8')) as { format: string; importedAt: string; commit?: string; files: Record<string, unknown> };
    return ok(`${ev.format} coverage for ${plural(Object.keys(ev.files).length, 'file')}, imported ${ev.importedAt}${ev.commit ? ` at ${ev.commit.slice(0, 8)}` : ''}.`);
  }
  if (what !== 'import' || !file) return fail('Usage: codeatlas evidence import <coverage-final.json | lcov.info | coverage.json> [--project <dir>]\n       codeatlas evidence status | clear');
  let text: string;
  try {
    text = fs.readFileSync(path.resolve(file), 'utf8');
  } catch {
    return fail(`Cannot read ${file}.`);
  }
  let cov;
  try {
    cov = parseCoverage(text);
  } catch (err) {
    return fail((err as Error).message);
  }
  const { result } = loadOrScan(project, out, VERSION);
  const files = result.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name);
  const head = spawnSync('git', ['-C', project, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const { evidence, unmatched } = toEvidence(cov, files, fsSource(project), { importedAt: new Date().toISOString(), ...(head.status === 0 ? { commit: head.stdout.trim() } : {}) });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(evidence));
  ok(`Imported ${cov.format} coverage for ${plural(Object.keys(evidence.files).length, 'file')} of the project.`);
  if (unmatched.length) note(`${plural(unmatched.length, 'file')} in the report could not be matched to a project file (e.g. ${unmatched.slice(0, 2).join(', ')}).`);
  note('Answers now mark what ran as [observed]. Evidence for a file goes stale when the file changes; import again after the next test run.');
}

/** `codeatlas agent-setup`: what to run and what to paste to connect an AI agent. Prints only; it never edits your files. */
function agentSetupCommand(values: Values): void {
  const wanted = values.agent ?? 'all';
  const ids = Object.keys(AGENTS) as AgentId[];
  if (wanted !== 'all' && !ids.includes(wanted as AgentId)) return fail(`--agent must be one of: ${ids.join(', ')}, all.`);
  const chosen = wanted === 'all' ? ids : [wanted as AgentId];
  const dir = resolveDir(values.project);
  const profile = values.profile ?? 'lean';
  if (profile !== 'lean' && profile !== 'full') return fail('--profile must be lean or full.');
  const configs = mcpConfigs(dir, launchCommand(), profile);
  const command = launchCommand()[0] === 'codeatlas' ? 'codeatlas' : launchCommand().map((p) => (/\s/.test(p) ? JSON.stringify(p) : p)).join(' ');
  console.log(`${bold('Connect an AI agent to codeatlas')} ${dim(dir)}\n`);
  console.log(`${bold('1. Connect it')} ${dim('(the agent then calls codeatlas tools instead of reading files)')}`);
  for (const id of chosen) {
    const cfg = configs[AGENTS[id].name];
    if (cfg) console.log(`\n${bold(AGENTS[id].name)} ${dim(`(${cfg.file})`)}\n${cfg.text}`);
  }
  console.log(`\n${bold('2. Tell it to use it')} ${dim('(paste into the file the agent reads for project instructions)')}`);
  const groups = new Map<string, string[]>();
  for (const id of chosen) groups.set(rulesFor(id, command), [...(groups.get(rulesFor(id, command)) ?? []), `${AGENTS[id].name}: ${AGENTS[id].rules}`]);
  for (const [text, who] of groups) console.log(`\n${dim(who.join('; '))}\n${text}`);
  note('Without MCP, the shell column in those rules works as is: agents that can run commands can call "codeatlas context ..." directly.');
}

/** `codeatlas diagram [dir]`: draw the architecture. Diagram text goes to stdout (or `--out`); everything else to stderr. */
function diagramCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const view = values.view ?? 'containers';
  const format = values.format ?? 'svg';
  const theme = values.theme ?? 'auto';
  if (!['containers', 'components', 'flow', 'calls', 'imports', 'flowchart'].includes(view)) return fail('--view must be containers, components, flow, calls, imports or flowchart.');
  const direction = values.direction ?? 'both';
  if (!['both', 'callees', 'callers'].includes(direction)) return fail('--direction must be both, callees or callers.');
  if (!['svg', 'mermaid', 'md'].includes(format)) return fail('--format must be svg, mermaid or md.');
  if (!['auto', 'light', 'dark'].includes(theme)) return fail('--theme must be auto, light or dark.');
  const target = values.out ? path.resolve(values.out) : undefined;
  if (target && isInside(dir, target)) return fail(`Refusing to write inside the project (${target}). Choose another --out.`);

  const result = scanRepo(dir);
  const open = result.findings.filter((f) => !readTriage(workDir(dir, 'scan'))[f.id]);
  const arch = deriveArchitecture(result.graph, open, fsSource(dir), { name: path.basename(dir) });
  if (arch.containers.length === 0) return fail('No TypeScript, JavaScript or Python files found here. Is this the right folder?');
  for (const w of result.warnings) console.error(`! ${w}`);

  let text: string;
  if (format === 'md') {
    text = renderMarkdown(arch, result.graph);
  } else {
    let diagram: Diagram | undefined;
    if (view === 'containers') {
      diagram = containersDiagram(arch);
    } else if (view === 'components') {
      const wanted = values.container;
      const container = wanted ? arch.containers.find((c) => c.name === wanted || c.path === wanted || c.id === wanted) : undefined;
      if (!container) return fail(`${wanted ? `No container "${wanted}".` : '--view components needs --container.'} Containers: ${arch.containers.map((c) => c.name).join(', ')}`);
      diagram = componentsDiagram(arch, container.id);
    } else if (view === 'flowchart') {
      if (!values.function) return fail('--view flowchart needs --function.');
      const ctx = makeCtx(result.graph, fsSource(dir));
      const found = resolveSymbol(ctx, values.function).filter((n) => n.kind === 'function');
      if (found.length !== 1) return fail(found.length ? `"${values.function}" matches ${found.length} functions: ${found.slice(0, 8).map((n) => `${n.loc?.file}:${n.name}`).join(', ')}. Use path/to/file.ts:name.` : `No function "${values.function}".`);
      const cfg = controlFlow(ctx, found[0]);
      if (!cfg) return fail(`Could not parse ${values.function}.`);
      diagram = flowchartDiagram(cfg);
    } else if (view === 'calls' || view === 'imports') {
      const calls = view === 'calls';
      const wanted = calls ? values.function : values.file;
      const flag = calls ? '--function' : '--file';
      const all = calls ? listFunctions(result.graph) : listFiles(result.graph);
      const exact = wanted ? all.filter((t) => t.id === wanted || t.name === wanted || (!calls && t.file === wanted)) : [];
      const found = exact.length > 0 ? exact : wanted ? all.filter((t) => t.name.includes(wanted)) : [];
      if (found.length !== 1) {
        const shown = (found.length > 1 ? found : all).slice(0, 20).map((t) => `  ${t.name}  ${dim(`${t.file}:${t.line}`)}`);
        return fail(`${found.length > 1 ? `"${wanted}" matches ${found.length}.` : wanted ? `No ${calls ? 'function' : 'file'} "${wanted}" with links.` : `--view ${view} needs ${flag}.`} ${calls ? 'Most connected functions' : 'Most connected files'}:\n${shown.join('\n')}`);
      }
      const opts = { direction: direction as 'both' | 'callees' | 'callers' };
      diagram = calls ? callMapDiagram(result.graph, found[0].id, opts) : importMapDiagram(result.graph, found[0].id, opts);
    } else {
      const routes = listRoutes(result.graph);
      const wanted = values.route;
      const matches = wanted ? routes.filter((r) => r.name === wanted || r.id === wanted) : [];
      const found = matches.length > 0 ? matches : wanted ? routes.filter((r) => r.name.includes(wanted)) : [];
      if (found.length !== 1) {
        const shown = (found.length > 1 ? found : routes).slice(0, 20).map((r) => `  ${r.name}  ${dim(`${r.file}:${r.line}`)}`);
        return fail(`${found.length > 1 ? `"${wanted}" matches ${found.length} routes.` : wanted ? `No route "${wanted}".` : '--view flow needs --route.'} Routes:\n${shown.join('\n')}`);
      }
      diagram = flowDiagram(result.graph, found[0].id, { name: arch.name });
    }
    if (!diagram) return fail('Nothing to draw for this view.');
    text = format === 'svg' ? renderSvg(diagram, { theme: theme as 'auto' | 'light' | 'dark' }) : renderMermaid(diagram);
  }

  if (!target) return void process.stdout.write(`${text}${text.endsWith('\n') ? '' : '\n'}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  ok(`Wrote ${format === 'md' ? 'architecture document' : `${view} diagram`}: ${target}`);
}

function viewCommand(folderArg: string | undefined, values: Values): void {
  const dir = path.resolve(folderArg ?? workDir(process.cwd(), 'scan'));
  serve(dir, { port: port(values), open: !values['no-open'], onPath: launchCommand()[0] === 'codeatlas' });
}

/** The command an MCP client should run: `codeatlas` when it is on PATH, else node + the launcher. */
export function launchCommand(): string[] {
  const onPath = spawnSync('sh', ['-c', 'command -v codeatlas'], { encoding: 'utf8' }).stdout.trim();
  return onPath ? ['codeatlas'] : [process.execPath, path.join(REPO_ROOT, 'bin', 'codeatlas.mjs')];
}

function mcpCommand(dirArg: string | undefined, values: Values): void {
  const dir = resolveDir(dirArg);
  const profile = values.profile ?? 'full';
  if (profile !== 'lean' && profile !== 'full') return fail('--profile must be lean or full.');
  if (values['print-config']) {
    console.log(`${bold('Connect an AI agent to codeatlas')} ${dim(dir)}\n`);
    for (const [client, cfg] of Object.entries(mcpConfigs(dir, launchCommand(), profile))) {
      console.log(`${bold(client)} ${dim(`(${cfg.file})`)}\n${cfg.text}\n`);
    }
    note('The agent can then list findings, read the code behind them, check callers, rescan after a fix and dismiss false positives.');
    return;
  }
  // stdout belongs to the MCP protocol from here on: no console.log.
  startMcp(dir, VERSION, profile).catch((err) => {
    process.stderr.write(`codeatlas mcp failed: ${(err as Error).message}\n`);
    process.exit(1);
  });
}

function doctorCommand(): void {
  const check = (label: string, good: boolean, detail: string): boolean => {
    (good ? ok : warn)(`${label}: ${detail}`);
    return good;
  };
  const version = (cmd: string, args: string[]): string | null => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    return r.status === 0 ? (r.stdout || r.stderr).trim().split('\n')[0] : null;
  };
  const major = Number(process.versions.node.split('.')[0]);
  const python = version('python3', ['--version']);
  const git = version('git', ['--version']);
  const cache = path.join(os.homedir(), '.cache');
  const results = [
    check('Node.js', major >= 20, `${process.versions.node}${major >= 20 ? '' : ' (version 20 or newer is needed)'}`),
    check('git', Boolean(git), git ?? 'not found. "review" needs it; scanning does not'),
    check('python3', Boolean(python), python ?? 'not found. Python files will be skipped'),
    check('viewer', ensureUi(), 'built'),
    check('results folder', fs.existsSync(cache) || fs.existsSync(os.homedir()), workDir('.', 'scan').replace(/\/[^/]+\/scan$/, '')),
  ];
  console.log(results.every(Boolean) ? '\nAll good.' : '\nSome optional pieces are missing; see above.');
}

const COMMANDS = ['check', 'review', 'export', 'context', 'agent-setup', 'bench', 'evidence', 'plan', 'note', 'install', 'uninstall', 'hook', 'diagram', 'scan', 'view', 'mcp', 'doctor', 'help', 'open'];

/** Edit distance, for "did you mean". */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
}

function main(): void {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: process.argv.slice(2), options, allowPositionals: true });
  } catch (err) {
    return fail(`${(err as Error).message}\nRun "codeatlas --help" for usage.`);
  }
  const { values, positionals } = parsed;
  if (values.version) return console.log(VERSION);
  if (values.help) return console.log(HELP);

  const [first, ...rest] = positionals;
  switch (first) {
    case 'review':
      return reviewCommand(rest[0], values);
    case 'check':
      return checkCommand(rest[0], values);
    case 'scan':
      return scanCommand(rest[0], values);
    case 'view':
      return viewCommand(rest[0], values);
    case 'diagram':
      return diagramCommand(rest[0], values);
    case 'export':
      return exportCommand(rest[0], values);
    case 'context':
      return contextCommand(rest, values);
    case 'agent-setup':
      return agentSetupCommand(values);
    case 'bench':
      return benchCommand(rest[0], values);
    case 'evidence':
      return evidenceCommand(rest, values);
    case 'install':
    case 'uninstall':
      return installCommand(first, rest, values);
    case 'hook':
      return hookCommand(rest[0]);
    case 'plan':
    case 'note':
      return memoryCommand(first, rest.join(' '), values);
    case 'doctor':
      return doctorCommand();
    case 'mcp':
      return mcpCommand(rest[0], values);
    case 'help':
      return console.log(HELP);
    case 'open':
      return openCommand(rest[0], values);
    default: {
      // `codeatlas` or `codeatlas ./some/folder`. Anything else that is not a folder is most likely a mistyped command.
      // A path that does not exist keeps the plain "is not a folder" message from resolveDir.
      if (first && !fs.existsSync(first) && !/[\\/]|^[.~]/.test(first)) {
        const near = COMMANDS.find((c) => distance(c, first) <= 2);
        return fail(`"${first}" is not a command or a folder.${near ? ` Did you mean "codeatlas ${near}"?` : ''} Run "codeatlas --help" to see what it can do.`);
      }
      return openCommand(first, values);
    }
  }
}

main();
