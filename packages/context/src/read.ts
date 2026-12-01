import { sourceLines, type GraphNode } from '@codeatlas/core';
import { answer, calleesOf, callersOf, choices, fileOf, isCode, Meter, resolve, signatureOf, where, type Answer, type Ctx } from './symbols';
import { pageRank, ranked, weightedGraph } from './rank';
import { relevance, type Relevant } from './relevance';
import { level, selectWithinBudget, type Candidate } from './select';
import { skeletonOf } from './skeleton';
import { historyEdges, historyNotes } from './history';
import { dataLine } from './data';
import { observedLine } from './observed';
import { estimateTokens } from './tokens';

export interface SymbolOptions {
  /** Longest body to print, in lines. Default 120; a longer one is cut with a note on how to see the rest. */
  maxLines?: number;
  /** First and last line to print, to read part of a long function. */
  lines?: [number, number];
  /** Leave out the callee and caller lists. */
  bare?: boolean;
  /** `skeleton`: only the declaration, branch and loop headers, calls and exits, with real line numbers. */
  mode?: 'full' | 'skeleton';
}

const numbered = (lines: string[], from: number, to: number): string[] => {
  const width = String(to).length;
  const out: string[] = [];
  for (let n = from; n <= to && n <= lines.length; n += 1) out.push(`${String(n).padStart(width)} | ${lines[n - 1]}`);
  return out;
};

/** What a function calls and who calls it, as short lines: the neighbours an agent needs, not their bodies. */
function neighbours(ctx: Ctx, n: GraphNode, meter: Meter): string[] {
  const out: string[] = [];
  const callees = calleesOf(ctx, n.id).filter((c) => isCode(c.node));
  if (callees.length) {
    out.push('Calls:');
    for (const { node } of callees.slice(0, 12)) {
      meter.touch(fileOf(node));
      out.push(`  ${signatureOf(ctx, node)}  ${where(node)}`);
    }
    if (callees.length > 12) out.push(`  … ${callees.length - 12} more`);
  }
  const callers = callersOf(ctx, n.id);
  if (callers.length) {
    out.push(`Called by ${callers.length}:`);
    for (const { node, edge } of callers.slice(0, 6)) {
      const at = edge.evidence ?? node.loc;
      meter.touch(at?.file);
      out.push(`  ${node.kind === 'file' ? 'module' : node.name}  ${at ? `${at.file}:${at.startLine}` : ''}`);
    }
    if (callers.length > 6) out.push(`  … ${callers.length - 6} more`);
  } else if (n.kind === 'function') out.push('Called by: no calls found (it may be an entry point, exported, or called as obj.fn() or dynamically, which are not always resolved).');
  const data = dataLine(ctx, n.id);
  if (data) out.push(data);
  const ran = observedLine(ctx, n);
  if (ran) out.push(ran);
  return out;
}

/** One function, class or route: its code with line numbers, then its neighbours. The cheap alternative to opening the file. */
export function readSymbol(ctx: Ctx, query: string, options: SymbolOptions = {}): Answer {
  const meter = new Meter(ctx);
  const matches = resolve(ctx, query);
  if (matches.length === 0) return answer(`Nothing named "${query}". Try codeatlas_find_symbol, or the file outline.`, meter);
  if (matches.length > 1) return answer(choices(ctx, query, matches), meter);
  const n = matches[0];
  const file = n.loc!.file;
  meter.touch(file);
  const all = sourceLines(ctx.source, file);
  if (!all) return answer(`${where(n)}: the file cannot be read.`, meter);
  const max = options.maxLines ?? 120;
  let [from, to] = options.lines ?? [n.loc!.startLine, n.loc!.endLine];
  from = Math.max(1, from);
  let cut = 0;
  if (to - from + 1 > max) {
    cut = to - from + 1 - max;
    to = from + max - 1;
  }
  const sk = options.mode === 'skeleton' && !options.lines ? skeletonOf(ctx, n) : undefined;
  const lines = sk
    ? [`${n.kind} ${n.name}  ${where(n)}  (skeleton: ${sk.kept} of ${sk.total} lines; read folded parts with lines: [from, to])`, sk.text]
    : [`${n.kind} ${n.name}  ${where(n)}`, ...numbered(all, from, to)];
  if (cut && !sk) lines.push(`… ${cut} more lines. Ask again with lines: [${to + 1}, ${n.loc!.endLine}], or mode: skeleton`);
  if (!options.bare) lines.push('', ...neighbours(ctx, n, meter), ...historyNotes(ctx, n, meter));
  return answer(lines.join('\n'), meter);
}

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'with', 'add', 'make', 'fix', 'change', 'update', 'use', 'when', 'that', 'this', 'it', 'is', 'be', 'from', 'into', 'how', 'why', 'what', 'where', 'new', 'all', 'not', 'so']);

/** "retry the payment webhook" -> ['retry', 'payment', 'webhook']; camelCase and snake_case names are split the same way. */
export const words = (text: string): string[] =>
  [...new Set(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)))];

/**
 * Where to start for a task described in plain words: the functions and files whose names share the most (and the rarest)
 * words with it. Plain keyword matching, no AI: it can miss, so it says what it matched on.
 */
export function entryPoints(ctx: Ctx, task: string, limit = 4): Array<{ node: GraphNode; matched: string[] }> {
  const wanted = words(task);
  if (wanted.length === 0) return [];
  const code = ctx.index.graph.nodes.filter((n) => isCode(n) && n.kind !== 'route');
  const nameWords = new Map<string, string[]>();
  const df = new Map<string, number>();
  for (const n of code) {
    const w = words(`${n.name} ${n.loc!.file}`);
    nameWords.set(n.id, w);
    for (const x of new Set(w)) df.set(x, (df.get(x) ?? 0) + 1);
  }
  const scored: Array<{ node: GraphNode; matched: string[]; score: number }> = [];
  for (const n of code) {
    const have = new Set(nameWords.get(n.id));
    const nameOnly = new Set(words(n.name));
    const matched = wanted.filter((w) => have.has(w));
    if (matched.length === 0) continue;
    const score = matched.reduce((s, w) => s + (nameOnly.has(w) ? 2 : 1) * Math.log(1 + code.length / (df.get(w) ?? 1)), 0) + 0.01 * callersOf(ctx, n.id).length;
    scored.push({ node: n, matched, score });
  }
  return scored.sort((a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : 1)).slice(0, limit).map(({ node, matched }) => ({ node, matched }));
}

export interface ContextOptions {
  /** Functions, classes or routes to start from (names, ids or `file:name`). */
  symbols?: string[];
  /** A plain-words description of the task: entry points are guessed from it when `symbols` is empty. */
  task?: string;
  /** Rough size of the answer, in tokens. Default 4000. */
  budget?: number;
}

/**
 * Everything needed to start work on something, in one answer that fits a budget: the entry points' code, then the
 * signatures of what they call and who calls them. When the budget is short, later entry points drop to a signature.
 */
export function contextPack(ctx: Ctx, options: ContextOptions): Answer {
  const budget = options.budget ?? 4000;
  const meter = new Meter(ctx);
  const head: string[] = [];
  const unresolved: string[] = [];
  const seeds: GraphNode[] = [];
  for (const q of options.symbols ?? []) {
    const m = resolve(ctx, q);
    if (m.length) seeds.push(...m.slice(0, 2));
    else unresolved.push(q);
  }

  let rel: Relevant[] = [];
  if (seeds.length) {
    // Named starting points: they come first, then what a walk from them reaches.
    const g = weightedGraph(ctx);
    const pr = pageRank(g, { seeds: new Map(seeds.map((n) => [n.id, 1])) });
    const code = new Set(ctx.index.graph.nodes.filter(isCode).map((n) => n.id));
    const start = new Set(seeds.map((n) => n.id));
    rel = [
      ...seeds.map((node, i): Relevant => ({ node, score: 2 - i * 1e-3, matched: [], via: 'words' })),
      ...ranked(g, pr, (id) => code.has(id) && !start.has(id)).slice(0, 40).map(({ id, score }): Relevant => ({ node: ctx.index.byId.get(id)!, score, matched: [], via: 'graph' })),
    ];
  } else if (options.task) {
    rel = relevance(ctx, options.task, { extraEdges: historyEdges(ctx) });
    if (rel.length) {
      head.push(`Entry points guessed from "${options.task}" (word match plus call graph, no AI; check they are the right ones):`);
      for (const r of rel.slice(0, 5)) head.push(`- ${where(r.node)} ${r.node.name}  [${r.matched.length ? r.matched.join(', ') : 'linked by calls'}]`);
      head.push('');
    } else head.push(`No function or file name shares words with "${options.task}". Try codeatlas_repo_map or codeatlas_find_symbol.`);
  }
  if (unresolved.length) head.push(`Not found: ${unresolved.join(', ')}`);
  if (rel.length === 0) return answer(head.length ? head.join('\n') : 'Give symbols or a task.', meter);

  // Candidates: the 30 most relevant pieces of code, each shown as a signature line or as its full code.
  const top = rel.slice(0, 30);
  const inTop = new Set(top.map((r) => r.node.id));
  const maxScore = top[0].score;
  const candidates: Candidate[] = top.map((r) => {
    const n = r.node;
    const all = sourceLines(ctx.source, n.loc!.file) ?? [];
    const calls = calleesOf(ctx, n.id).filter((c) => isCode(c.node));
    const callers = callersOf(ctx, n.id);
    const links = [
      calls.length ? `calls: ${calls.slice(0, 8).map((c) => c.node.name).join(', ')}${calls.length > 8 ? ` +${calls.length - 8}` : ''}` : '',
      callers.length ? `called by: ${callers.slice(0, 4).map((c) => { const at = c.edge.evidence ?? c.node.loc; return `${c.node.kind === 'file' ? 'module' : c.node.name}${at ? ` (${at.file}:${at.startLine})` : ''}`; }).join(', ')}${callers.length > 4 ? ` +${callers.length - 4}` : ''}` : '',
    ].filter(Boolean);
    const body = [`## ${n.kind} ${n.name}  ${where(n)}`, ...numbered(all, n.loc!.startLine, n.loc!.endLine), ...links, ''].join('\n');
    const sig = `- ${n.kind === 'route' ? n.name : signatureOf(ctx, n)}  ${where(n)}`;
    const skel = n.kind === 'route' ? undefined : skeletonOf(ctx, n);
    return {
      id: n.id,
      relevance: r.score / maxScore,
      levels: [
        level('signature', sig, 0.35),
        // The skeleton is a level of its own only when it is clearly shorter than the code.
        ...(skel && skel.kept < skel.total * 0.75 ? [level('skeleton', [`## ${n.kind} ${n.name}  ${where(n)}  (skeleton)`, skel.text, ...links, ''].join('\n'), 0.7)] : []),
        ...(all.length ? [level('body', body, 1)] : []),
      ],
      // Full code shows the calls it makes, so it half-covers those callees.
      covers: new Map(calls.filter((c) => inTop.has(c.node.id)).map((c) => [c.node.id, 0.5])),
    };
  });
  const reserve = estimateTokens(head.join('\n')) + 40; // header, section title and the cost line
  // A tiny budget still gets some code: at least 40% of it, even if the header pushes the answer a little over.
  const picked = selectWithinBudget(candidates, Math.max(budget - reserve, Math.floor(budget * 0.4)));

  const bodies = picked.filter((p) => p.level.name !== 'signature');
  const sigs = picked.filter((p) => p.level.name === 'signature');
  const lines = [...head];
  for (const p of bodies) {
    meter.touch(ctx.index.byId.get(p.id)?.loc?.file);
    lines.push(p.level.text);
  }
  if (sigs.length) {
    lines.push(`Also relevant (code left out to fit the budget; read with codeatlas_read_symbol):`);
    for (const p of sigs) {
      meter.touch(ctx.index.byId.get(p.id)?.loc?.file);
      lines.push(p.level.text);
    }
  }
  return answer(lines.join('\n'), meter);
}
