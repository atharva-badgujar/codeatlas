import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { findingSeverity, indexGraph, SEVERITIES, severityRank, sourceLines, type EdgeKind, type Finding, type Graph, type GraphIndex, type GraphNode, type Source } from '@codeatlas/core';
import { fsSource, type ScanResult } from '@codeatlas/engine';
import { SessionMemory, apiSurface, contextPack, zoom, dataReport, flowReport, knowledgeReport, makeNote, planReport, riskReport, impact, makeCtx, outline, readSymbol, repoMap, runBatch, testsFor, tracePath, usages, MAX_BATCH, type Answer, type Ctx } from '@codeatlas/context';
import { reviewRepo, suggestRange } from '@codeatlas/review';
import { contextExtras, loadOrScan } from './cache';
import { verifyEdit } from './verify';
import { addNote, allKnowledge, savePlan } from './memory';
import { TRIAGE_REASONS, readTriage, setTriage } from './results';
import { workDir } from './paths';

const KINDS = ['import-cycle', 'duplicate-code', 'unused-function', 'unmatched-endpoint', 'auth-issue'] as const;
const LABEL = { major: 'Major', minor: 'Minor', nitpick: 'Nitpick' } as const;
const MAX_TEXT = 24_000;
const CALL_GRAPH_KINDS: EdgeKind[] = ['calls', 'references', 'handles', 'http-calls'];

const INSTRUCTIONS = `codeatlas is a deterministic (no AI) map of this repository: imports, calls, HTTP routes and client calls,
plus findings (circular imports, duplicate code, unused functions, client calls with no server route, login and access problems).
Use it to read less: each answer is a few hundred tokens and says what reading the files whole would have cost.

Instead of grepping and opening files:
- codeatlas_repo_map for the layout (pass focus to centre it), codeatlas_outline for one file's functions.
- codeatlas_read_symbol for one function's code with its callers and callees (mode skeleton: only headers, calls and exits); codeatlas_flow for its control flow; codeatlas_usages instead of grep.
- codeatlas_context with a task in plain words, or symbols, to get the starting code for a task within a token budget.
- codeatlas_data for tables and the code that reads or writes them; codeatlas_api for routes and the client calls that reach them; codeatlas_tests for which tests cover code and how to run them.
- codeatlas_trace "does A reach B", codeatlas_impact "what breaks if I change this" (with files that usually change with it, from git), codeatlas_risk for hotspots.
- codeatlas_batch when you need several of these at once.
Before a change, codeatlas_plan; codeatlas_knowledge for decisions, owners and notes (codeatlas_note to add one).
Then edit, and codeatlas_verify before you finish: it lists new problems, callers to update after a signature change, edits outside the plan, and tests to run.
Findings: codeatlas_list_findings (severity major first), codeatlas_get_finding. Severity = how much it matters; certainty
(certain/likely/possible) = how sure the analysis is. "possible" findings are hints: verify before acting.
Dismiss wrong or deliberate findings with codeatlas_dismiss_finding.
Calls are found from the code as written: dynamic calls, callbacks and calls from outside the project are not seen.
codeatlas never edits code. It only reads the project and writes its own results outside the project.`;

/**
 * Every tool's definition is sent to the model on every turn, so a smaller set is a lasting saving. `lean` keeps what a
 * coding agent needs (the context tools, verify, and batch, which reaches the rest); `full` adds findings triage and the older tools.
 */
export type Profile = 'lean' | 'full';
export const LEAN_TOOLS = new Set(['codeatlas_repo_map', 'codeatlas_read_symbol', 'codeatlas_usages', 'codeatlas_context', 'codeatlas_impact', 'codeatlas_tests', 'codeatlas_verify', 'codeatlas_batch', 'codeatlas_data', 'codeatlas_plan', 'codeatlas_knowledge', 'codeatlas_zoom']);

const LEAN_INSTRUCTIONS = `codeatlas is a deterministic (no AI) map of this repository. Use it to read less: each answer is a few hundred tokens and says what reading the files whole would have cost.
- codeatlas_zoom to drill down areas → files → functions, or codeatlas_repo_map for the layout (focus centres it). codeatlas_read_symbol for one function's code with callers and callees (mode skeleton for long ones). codeatlas_usages instead of grep.
- codeatlas_context with a task in plain words (or symbols) for starting code within a token budget.
- codeatlas_impact before changing shared code; codeatlas_tests for which tests cover it and how to run them.
- codeatlas_batch for several questions in one call: map, outline, symbol, skeleton, usages, impact, tests, api (routes and their client calls), task, trace, flow (a function's control flow), risk (hotspots), data (tables and who touches them).
- Before a change, codeatlas_plan (goal, files, symbols) returns what else it will probably touch; codeatlas_knowledge for decisions, owners and notes.
- After editing, codeatlas_verify before you finish: new problems, callers to update after a signature change, edits outside the plan, tests to run.
Calls are found from the code as written: dynamic calls, callbacks and obj.fn() calls are not always seen, so a "no callers" answer is not proof.`;

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (truncated)` : s }] });
const fail = (s: string) => ({ ...text(s), isError: true });
const where = (f: Finding): string => (f.evidence[0] ? `${f.evidence[0].file}:${f.evidence[0].startLine}` : '');

/** Lines around a location, numbered, with the flagged lines marked `>`. Read straight from the project. */
function excerpt(source: Source, file: string, start: number, end: number, pad = 3): string {
  const lines = sourceLines(source, file);
  if (!lines) return '  (file not readable)';
  const from = Math.max(1, start - pad);
  const to = Math.min(lines.length, Math.max(end, start) + pad, from + 60);
  const out: string[] = [];
  for (let n = from; n <= to; n += 1) {
    const mark = n >= start && n <= end ? '>' : ' ';
    out.push(`${mark}${String(n).padStart(6)} | ${lines[n - 1].slice(0, 220)}`);
  }
  return out.join('\n');
}

/** MCP server over stdio. stdout carries the protocol only, so nothing here may print to it. */
export async function startMcp(dirArg: string, version: string, profile: Profile = 'full'): Promise<void> {
  const project = path.resolve(dirArg);
  const out = workDir(project, 'scan');
  const projectSource = fsSource(project); // read live, so the code shown is always the code on disk
  let current: ScanResult | null = null;

  // Reuses the results on disk while no file has changed, and writes new ones (the viewer shows the same results).
  const scan = (): ScanResult => {
    current = loadOrScan(project, out, version).result;
    return current;
  };
  const get = (): ScanResult => current ?? scan();
  // The adjacency index is rebuilt only when a rescan produces a new graph.
  const indexes = new WeakMap<Graph, GraphIndex>();
  const indexed = (r: ScanResult): GraphIndex => {
    let index = indexes.get(r.graph);
    if (!index) indexes.set(r.graph, (index = indexGraph(r.graph)));
    return index;
  };
  // The same for the context tools: built once per graph, and a running total of what they saved.
  const contexts = new WeakMap<Graph, Ctx>();
  const ctxOf = (): Ctx => {
    const r = get();
    let c = contexts.get(r.graph);
    if (!c) contexts.set(r.graph, (c = makeCtx(r.graph, projectSource, contextExtras(project, out))));
    return c;
  };
  const ledger = { calls: 0, tokens: 0, naive: 0 };
  const memory = new SessionMemory();
  let current_tool = '';
  // Every answer goes through here: code already shown this session is replaced by a reference, and each call is
  // logged beside the results (never in the project) so the viewer can replay what the agent looked at.
  const serve = (a: Answer) => {
    const body = memory.dedupe(a.text, current_tool);
    const tokens = Math.ceil(body.length / 3.6);
    ledger.calls += 1;
    ledger.tokens += tokens;
    ledger.naive += Math.max(a.naive, tokens);
    try {
      fs.mkdirSync(out, { recursive: true });
      fs.appendFileSync(path.join(out, 'agent-log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), tool: current_tool, tokens, naive: Math.max(a.naive, tokens), files: a.fileList })}\n`);
    } catch {
      /* the log is a convenience; an answer never fails because of it */
    }
    return text(body);
  };
  const nodeName = (n?: GraphNode): string => (n ? `${n.name}${n.loc ? ` (${n.loc.file}:${n.loc.startLine})` : ''}` : '?');
  const line = (f: Finding, dismissed?: string): string =>
    `- [${LABEL[findingSeverity(f)]}] ${f.title} | ${where(f)} | ${f.certainty} | id: ${f.id}${dismissed ? ` | dismissed (${dismissed})` : ''}`;

  const server = new McpServer({ name: 'codeatlas', version }, { instructions: profile === 'lean' ? LEAN_INSTRUCTIONS : INSTRUCTIONS });
  if (profile === 'lean') {
    const register = server.registerTool.bind(server) as (name: string, ...rest: unknown[]) => unknown;
    (server as unknown as { registerTool: typeof register }).registerTool = (name, ...rest) => (LEAN_TOOLS.has(name) ? register(name, ...rest) : undefined);
  }
  const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
  {
    // Remember which tool is answering, for the session memory and the log.
    const register = server.registerTool.bind(server) as (name: string, config: unknown, handler: (...a: unknown[]) => unknown) => unknown;
    (server as unknown as { registerTool: typeof register }).registerTool = (name, config, handler) =>
      register(name, config, (...args: unknown[]) => {
        current_tool = `${name}${args[0] && typeof args[0] === 'object' ? ` ${JSON.stringify(args[0]).slice(0, 80)}` : ''}`;
        return handler(...args);
      });
  }

  server.registerTool(
    'codeatlas_repo_map',
    {
      title: 'Repo map',
      description: 'Ranked outline of the repo within a token budget. Use first, instead of listing and reading files.',
      inputSchema: { budget: z.number().int().min(300).max(12000).optional(), focus: z.string().optional().describe('Folder, file or function') },
      annotations: readOnly,
    },
    async ({ budget, focus }) => serve(repoMap(ctxOf(), { budget, focus })),
  );

  server.registerTool(
    'codeatlas_outline',
    {
      title: 'File outline',
      description: 'A file\'s functions with signatures, lines and caller counts. Instead of opening it.',
      inputSchema: { path: z.string().describe('Path relative to the project root') },
      annotations: readOnly,
    },
    async ({ path: file }) => serve(outline(ctxOf(), file)),
  );

  server.registerTool(
    'codeatlas_read_symbol',
    {
      title: 'Read one symbol',
      description: 'One function, class or route: numbered code, callees, callers. Instead of reading the file.',
      inputSchema: {
        symbol: z.string().describe('Name or file.ts:name'),
        lines: z.tuple([z.number().int(), z.number().int()]).optional(),
        bare: z.boolean().optional(),
        mode: z.enum(['full', 'skeleton']).optional(),
      },
      annotations: readOnly,
    },
    async ({ symbol, lines, bare, mode }) => serve(readSymbol(ctxOf(), symbol, { lines, bare, mode })),
  );

  server.registerTool(
    'codeatlas_context',
    {
      title: 'Task context',
      description: 'Starting code for a task, within a token budget. Give a task in words or symbols.',
      inputSchema: { symbols: z.array(z.string()).optional(), task: z.string().optional(), budget: z.number().int().min(500).max(20000).optional() },
      annotations: readOnly,
    },
    async ({ symbols, task, budget }) => serve(contextPack(ctxOf(), { symbols, task, budget })),
  );

  server.registerTool(
    'codeatlas_trace',
    {
      title: 'Trace a call path',
      description: 'Shortest call chain from one function to another.',
      inputSchema: { from: z.string(), to: z.string() },
      annotations: readOnly,
    },
    async ({ from, to }) => serve(tracePath(ctxOf(), from, to)),
  );

  server.registerTool(
    'codeatlas_impact',
    {
      title: 'Impact of a change',
      description: 'What changing a function can break: callers, files, routes, data, tests, co-changing files.',
      inputSchema: { symbol: z.string(), depth: z.number().int().min(1).max(5).optional() },
      annotations: readOnly,
    },
    async ({ symbol, depth }) => serve(impact(ctxOf(), symbol, depth)),
  );

  server.registerTool(
    'codeatlas_usages',
    {
      title: 'Find usages',
      description: 'Every call site of a function, or importer of a file, with the code line. Instead of grep.',
      inputSchema: { symbol: z.string().describe('Function or file path') },
      annotations: readOnly,
    },
    async ({ symbol }) => serve(usages(ctxOf(), symbol)),
  );

  server.registerTool(
    'codeatlas_tests',
    {
      title: 'Tests for code',
      description: 'Tests that cover a function or file, and the command to run them.',
      inputSchema: { target: z.string() },
      annotations: readOnly,
    },
    async ({ target }) => serve(testsFor(ctxOf(), target)),
  );

  server.registerTool(
    'codeatlas_api',
    {
      title: 'HTTP routes',
      description: 'HTTP routes with handlers and client-call counts; with a route, its handler and every client call site.',
      inputSchema: { route: z.string().optional() },
      annotations: readOnly,
    },
    async ({ route }) => serve(apiSurface(ctxOf(), route)),
  );

  server.registerTool(
    'codeatlas_zoom',
    {
      title: 'Zoom',
      description: 'Drill down one level at a time: areas, then a file, then a function skeleton. No id: the areas.',
      inputSchema: { id: z.string().optional() },
      annotations: readOnly,
    },
    async ({ id }) => serve(zoom(ctxOf(), id)),
  );

  server.registerTool(
    'codeatlas_plan',
    {
      title: 'Record a plan',
      description: 'Before editing: record what you will change; returns what else will likely need a look.',
      inputSchema: { goal: z.string(), files: z.array(z.string()).optional(), symbols: z.array(z.string()).optional() },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ goal, files = [], symbols = [] }) => {
      const plan = { goal, files, symbols };
      savePlan(project, plan);
      return serve(planReport(ctxOf(), plan));
    },
  );

  server.registerTool(
    'codeatlas_knowledge',
    {
      title: 'What is known',
      description: 'Decisions, owners, READMEs, TODO/FIXME markers and notes about a file, function or topic.',
      inputSchema: { query: z.string() },
      annotations: readOnly,
    },
    async ({ query }) => serve(knowledgeReport(ctxOf(), allKnowledge(project, ctxOf()), query)),
  );

  server.registerTool(
    'codeatlas_note',
    {
      title: 'Record a note',
      description: 'Save a finding about the code for later sessions, citing file:line or a function. Goes stale if that code changes.',
      inputSchema: { text: z.string().max(1000), evidence: z.array(z.string()).min(1) },
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ text: body, evidence }) => {
      const note = makeNote(ctxOf(), body, evidence);
      if (typeof note === 'string') return fail(note);
      const n = addNote(project, note);
      return text(`Noted (${n} notes for this project). It shows up in codeatlas_knowledge, and is marked stale if the cited code changes.`);
    },
  );

  server.registerTool(
    'codeatlas_data',
    {
      title: 'Data access',
      description: 'Tables and collections, and the code and routes that read, write or delete them.',
      inputSchema: { entity: z.string().optional() },
      annotations: readOnly,
    },
    async ({ entity }) => serve(dataReport(ctxOf(), entity)),
  );

  server.registerTool(
    'codeatlas_risk',
    {
      title: 'Hotspots',
      description: 'Hotspots: complicated code that changes often (complexity × git churn).',
      inputSchema: {},
      annotations: readOnly,
    },
    async () => serve(riskReport(ctxOf())),
  );

  server.registerTool(
    'codeatlas_flow',
    {
      title: 'Control flow',
      description: 'Control flow of one function: decisions, loops, exits. Understand it without reading it.',
      inputSchema: { symbol: z.string() },
      annotations: readOnly,
    },
    async ({ symbol }) => serve(flowReport(ctxOf(), symbol)),
  );

  server.registerTool(
    'codeatlas_batch',
    {
      title: 'Several questions at once',
      description: `Up to ${MAX_BATCH} questions in one call: map, outline, symbol, skeleton, usages, impact, tests, api, task, trace, flow, risk, data.`,
      inputSchema: {
        ops: z.array(z.object({ op: z.enum(['map', 'outline', 'symbol', 'skeleton', 'usages', 'impact', 'tests', 'api', 'task', 'trace', 'flow', 'risk', 'data']), arg: z.string().optional(), to: z.string().optional(), budget: z.number().int().optional() })).min(1).max(MAX_BATCH),
      },
      annotations: readOnly,
    },
    async ({ ops }) => serve(runBatch(ctxOf(), ops.map((o) => (o.op === 'trace' ? { op: 'trace' as const, arg: o.arg ?? '', to: o.to ?? '' } : { op: o.op, arg: o.arg, budget: o.budget })))),
  );

  server.registerTool(
    'codeatlas_verify',
    {
      title: 'Verify my edit',
      description: 'After editing, before finishing: new problems, callers to update, edits outside the plan, tests to run.',
      inputSchema: { base: z.string().optional(), head: z.string().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ base, head }) => {
      try {
        const v = verifyEdit(project, workDir(project, 'review'), { base, head });
        ledger.calls += 1;
        ledger.tokens += Math.ceil(v.text.length / 3.6);
        return text(v.text);
      } catch (err) {
        return fail(`Verify failed: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'codeatlas_overview',
    { title: 'Project overview', description: 'Project size and open findings by kind and severity.', annotations: readOnly },
    async () => {
      const r = get();
      const triage = readTriage(out);
      const open = r.findings.filter((f) => !triage[f.id]);
      const count = (pred: (f: Finding) => boolean) => open.filter(pred).length;
      const files = new Map<string, number>();
      for (const f of open) for (const l of new Set(f.evidence.map((e) => e.file))) files.set(l, (files.get(l) ?? 0) + 1);
      return text(
        [
          `Project: ${project}`,
          `${r.stats.files} files, ${r.stats.functions} functions, ${r.stats.routes} server routes, ${r.stats.endpoints} client calls.`,
          `Open findings: ${open.length} (${SEVERITIES.map((s) => `${count((f) => findingSeverity(f) === s)} ${s}`).join(', ')}); dismissed: ${r.findings.length - open.length}.`,
          `By kind: ${KINDS.map((k) => `${k} ${count((f) => f.kind === k)}`).join(', ')}.`,
          `Files with the most findings: ${[...files].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, n]) => `${f} (${n})`).join(', ') || 'none'}.`,
          ...r.warnings.map((w) => `Note: ${w}`),
          ledger.calls ? `This session: ${ledger.calls} context answers, ~${ledger.tokens} tokens, against ~${ledger.naive} to read the files whole; ~${memory.saved} more saved by not resending code already shown (estimates).` : '',
          'Next: codeatlas_repo_map for the layout, or codeatlas_list_findings with severity "major".',
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'codeatlas_list_findings',
    {
      title: 'List findings',
      description: 'Findings, most serious first; filter by severity, kind or path.',
      inputSchema: {
        severity: z.enum(SEVERITIES).optional().describe('major, minor or nitpick'),
        kind: z.enum(KINDS).optional(),
        file: z.string().optional().describe('Only findings whose evidence path contains this text'),
        include_dismissed: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional().describe('Default 30'),
      },
      annotations: readOnly,
    },
    async ({ severity, kind, file, include_dismissed, limit }) => {
      const triage = readTriage(out);
      const list = get()
        .findings.filter((f) => (include_dismissed || !triage[f.id]) && (!severity || findingSeverity(f) === severity) && (!kind || f.kind === kind))
        .filter((f) => !file || f.evidence.some((l) => l.file.includes(file)))
        .sort((a, b) => severityRank(a) - severityRank(b));
      const shown = list.slice(0, limit ?? 30);
      if (shown.length === 0) return text('No findings match.');
      return text(
        [`${list.length} finding(s)${list.length > shown.length ? `, showing ${shown.length}` : ''}:`, ...shown.map((f) => line(f, triage[f.id]?.reason)), '', 'Use codeatlas_get_finding with an id for evidence and code.'].join('\n'),
      );
    },
  );

  server.registerTool(
    'codeatlas_get_finding',
    {
      title: 'Get a finding',
      description: 'One finding: why it was flagged, certainty, and the code at each piece of evidence.',
      inputSchema: { id: z.string().describe('Finding id from codeatlas_list_findings') },
      annotations: readOnly,
    },
    async ({ id }) => {
      const f = get().findings.find((x) => x.id === id);
      if (!f) return fail(`No finding with id "${id}". Ids come from codeatlas_list_findings; run codeatlas_rescan if the code changed a lot.`);
      const t = readTriage(out)[id];
      return text(
        [
          `${f.title}`,
          `Severity: ${LABEL[findingSeverity(f)]} | Kind: ${f.kind} | Certainty: ${f.certainty}${t ? ` | Dismissed: ${t.reason}${t.note ? ` (${t.note})` : ''}` : ''}`,
          '',
          f.detail,
          '',
          'Evidence:',
          ...f.evidence.slice(0, 8).flatMap((l) => [`${l.file}:${l.startLine}-${l.endLine}`, excerpt(projectSource, l.file, l.startLine, l.endLine), '']),
          f.certainty === 'possible' ? 'This is a hint, not proof: read the callers before changing anything.' : '',
          'After fixing, call codeatlas_rescan to confirm.',
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'codeatlas_file_findings',
    {
      title: 'Findings in a file',
      description: 'Open findings that point at one file, with line numbers. Useful before editing that file.',
      inputSchema: { path: z.string().describe('File path relative to the project root, e.g. src/api/routes/session.js') },
      annotations: readOnly,
    },
    async ({ path: file }) => {
      const triage = readTriage(out);
      const list = get().findings.filter((f) => !triage[f.id] && f.evidence.some((l) => l.file === file));
      return text(list.length ? [`${list.length} open finding(s) in ${file}:`, ...list.map((f) => line(f))].join('\n') : `No open findings in ${file}.`);
    },
  );

  server.registerTool(
    'codeatlas_find_symbol',
    {
      title: 'Find a symbol',
      description: 'Find functions, routes, client calls or files by name.',
      inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() },
      annotations: readOnly,
    },
    async ({ query, limit }) => {
      const q = query.toLowerCase();
      const score = (n: GraphNode) => {
        const name = n.name.toLowerCase();
        return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 9;
      };
      const hits = get()
        .graph.nodes.filter((n) => ['function', 'route', 'endpoint', 'file', 'class'].includes(n.kind) && score(n) < 9)
        .sort((a, b) => score(a) - score(b) || a.name.length - b.name.length)
        .slice(0, limit ?? 15);
      return text(hits.length ? hits.map((n) => `- ${n.kind} ${nodeName(n)} | id: ${n.id}`).join('\n') : `Nothing named like "${query}".`);
    },
  );

  server.registerTool(
    'codeatlas_call_graph',
    {
      title: 'Callers and callees',
      description: 'Callers and callees of a function, up to 3 hops.',
      inputSchema: {
        symbol: z.string().describe('Function or route name, or an id from codeatlas_find_symbol'),
        direction: z.enum(['callers', 'callees', 'both']).optional(),
        depth: z.number().int().min(1).max(3).optional(),
      },
      annotations: readOnly,
    },
    async ({ symbol, direction = 'both', depth = 1 }) => {
      const index = indexed(get());
      const { graph, byId } = index;
      const matches = byId.has(symbol) ? [byId.get(symbol)!] : graph.nodes.filter((n) => (n.kind === 'function' || n.kind === 'route') && n.name === symbol);
      if (matches.length === 0) return fail(`No function or route named "${symbol}". Try codeatlas_find_symbol.`);
      if (matches.length > 1) return text(`"${symbol}" is ambiguous. Pass one of these ids:\n${matches.map((n) => `- ${nodeName(n)} | id: ${n.id}`).join('\n')}`);
      const start = matches[0];
      const walk = (dir: 'callers' | 'callees'): string[] =>
        index
          .reach(start.id, { direction: dir, kinds: CALL_GRAPH_KINDS, hops: depth, skip: (n) => n.kind === 'unknown' })
          .reached.map(({ node, edge, hops }) => `${'  '.repeat(hops - 1)}- ${edge.kind === 'calls' ? '' : `[${edge.kind}] `}${nodeName(node)}${edge.confidence === 'heuristic' ? ' (uncertain link)' : ''}`);
      const parts = [`${nodeName(start)}`];
      if (direction !== 'callees') {
        const lines = walk('callers');
        parts.push('', 'Callers:', ...(lines.length ? lines : ['- none found (it may still be called dynamically or from outside the project)']));
      }
      if (direction !== 'callers') {
        const lines = walk('callees');
        parts.push('', 'Calls:', ...(lines.length ? lines : ['- none inside the project']));
      }
      return text(parts.join('\n'));
    },
  );

  server.registerTool(
    'codeatlas_rescan',
    {
      title: 'Rescan',
      description: 'Rescan after edits: which findings were fixed and which are new.',
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const before = new Map((current?.findings ?? []).map((f) => [f.id, f]));
      const after = scan();
      const now = new Set(after.findings.map((f) => f.id));
      const fixed = [...before.values()].filter((f) => !now.has(f.id));
      const added = after.findings.filter((f) => before.size > 0 && !before.has(f.id));
      return text(
        [
          `Rescanned ${after.stats.files} files: ${after.findings.length} findings.`,
          before.size ? `Gone since the last scan (${fixed.length}):` : '',
          ...fixed.slice(0, 30).map((f) => line(f)),
          before.size ? `New since the last scan (${added.length}):` : '',
          ...added.slice(0, 30).map((f) => line(f)),
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'codeatlas_review_changes',
    {
      title: 'Review changes',
      description:
        'Structural review of a change: new and resolved findings, removed functions still called, blast radius of edited functions. ' +
        'Without arguments it reviews uncommitted changes, else the branch against main, else the last commit.',
      inputSchema: { base: z.string().optional().describe('Git ref to compare against'), head: z.string().optional().describe('Git ref, or WORKTREE') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ base, head }) => {
      try {
        const range = base ? { base, head: head ?? 'HEAD', description: `${base} → ${head ?? 'HEAD'}` } : suggestRange(project);
        const r = reviewRepo({ dir: project, base: range.base, head: head ?? range.head, outDir: workDir(project, 'review') });
        return text(`Compared ${range.description}.\n\n${r.markdown}`);
      } catch (err) {
        return fail(`Review failed: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'codeatlas_dismiss_finding',
    {
      title: 'Dismiss a finding',
      description: 'Mark a finding as not needing work, with a reason. Stored outside the project.',
      inputSchema: { id: z.string(), reason: z.enum(TRIAGE_REASONS as [string, ...string[]]), note: z.string().max(500).optional() },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ id, reason, note }) => {
      const f = get().findings.find((x) => x.id === id);
      if (!f) return fail(`No finding with id "${id}".`);
      setTriage(out, id, { state: 'dismissed', reason: reason as (typeof TRIAGE_REASONS)[number], note, title: f.title, at: new Date().toISOString() });
      return text(`Dismissed "${f.title}" as ${reason}. It is hidden from lists and the viewer; codeatlas_reopen_finding undoes this.`);
    },
  );

  server.registerTool(
    'codeatlas_reopen_finding',
    { title: 'Reopen a finding', description: 'Undo a dismissal.', inputSchema: { id: z.string() }, annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false } },
    async ({ id }) => {
      if (!readTriage(out)[id]) return text(`"${id}" is not dismissed.`);
      setTriage(out, id, null);
      return text(`Reopened ${id}.`);
    },
  );

  await server.connect(new StdioServerTransport());
}

/** Ready-to-paste configuration for common MCP clients. */
export function mcpConfigs(project: string, command: string[], profile: Profile = 'full'): Record<string, { file: string; text: string }> {
  const [cmd, ...args] = command;
  const all = [...args, 'mcp', project, ...(profile === 'lean' ? ['--profile', 'lean'] : [])];
  const q = (s: string) => (/^[\w./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  return {
    'Claude Code': { file: 'terminal', text: `claude mcp add codeatlas -- ${[cmd, ...all].map(q).join(' ')}` },
    Codex: { file: '~/.codex/config.toml', text: `[mcp_servers.codeatlas]\ncommand = ${JSON.stringify(cmd)}\nargs = ${JSON.stringify(all)}` },
    OpenCode: { file: 'opencode.json', text: JSON.stringify({ $schema: 'https://opencode.ai/config.json', mcp: { codeatlas: { type: 'local', command: [cmd, ...all], enabled: true } } }, null, 2) },
    Antigravity: { file: 'its MCP servers settings (raw config)', text: JSON.stringify({ mcpServers: { codeatlas: { command: cmd, args: all } } }, null, 2) },
    Cursor: { file: '.cursor/mcp.json', text: JSON.stringify({ mcpServers: { codeatlas: { command: cmd, args: all } } }, null, 2) },
    'Any MCP client': { file: 'mcp config', text: JSON.stringify({ mcpServers: { codeatlas: { command: cmd, args: all } } }, null, 2) },
  };
}
