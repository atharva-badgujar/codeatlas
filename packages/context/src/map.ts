import { isTestPath, type GraphNode } from '@codeatlas/core';
import { answer, callersOf, fileOf, isCode, Meter, signatureOf, type Answer, type Ctx } from './symbols';
import { pageRank, weightedGraph } from './rank';
import { estimateTokens } from './tokens';

export interface MapOptions {
  /** Rough size of the answer, in tokens. Default 1500. */
  budget?: number;
  /** A folder, file or function name to centre the map on: it and what it touches rank first. */
  focus?: string;
  includeTests?: boolean;
}

interface FileScore {
  file: string;
  score: number;
  symbols: Array<{ node: GraphNode; fanIn: number; rank: number }>;
  importedBy: number;
}

/**
 * Files ranked by PageRank over the weighted code graph: a file matters as much as the code in it and its links do, not
 * just how many callers it has. With a focus, the walk restarts at the focus (personalized PageRank), so the map centres
 * on it and on what it touches, near before far, and the focus's own files come first.
 */
const rankFiles = (ctx: Ctx, focus: string | undefined, includeTests: boolean): FileScore[] => {
  const { graph, inn } = ctx.index;
  const g = weightedGraph(ctx);
  const direct = new Set<string>();
  const seeds = new Map<string, number>();
  if (focus) {
    const prefix = focus.endsWith('/') ? focus : `${focus}/`;
    for (const n of graph.nodes) {
      const file = fileOf(n);
      if (!file) continue;
      if ((n.kind === 'file' && (file === focus || file.startsWith(prefix))) || (isCode(n) && n.name === focus)) {
        direct.add(file);
        seeds.set(n.id, 1);
      }
    }
  }
  const pr = pageRank(g, { seeds: seeds.size ? seeds : undefined });
  const score = (id: string): number => pr[g.index.get(id) ?? -1] ?? 0;

  const files = new Map<string, FileScore>();
  const at = (file: string): FileScore => {
    let f = files.get(file);
    if (!f) files.set(file, (f = { file, score: 0, symbols: [], importedBy: 0 }));
    return f;
  };
  for (const n of graph.nodes) {
    const file = fileOf(n);
    if (!file || (!includeTests && isTestPath(file))) continue;
    if (n.kind === 'file') {
      at(file).importedBy = (inn.get(n.id) ?? []).filter((e) => e.kind === 'imports').length;
      at(file).score += score(n.id);
    } else if (isCode(n) && n.kind !== 'route') {
      at(file).symbols.push({ node: n, fanIn: callersOf(ctx, n.id).length, rank: score(n.id) });
      at(file).score += score(n.id);
    }
  }
  for (const f of files.values()) {
    f.symbols.sort((a, b) => b.rank - a.rank || a.node.loc!.startLine - b.node.loc!.startLine);
    if (direct.has(f.file)) f.score += 1; // PageRank sums to 1, so this puts the focus's own files first
  }
  return [...files.values()].filter((f) => f.symbols.length > 0).sort((a, b) => b.score - a.score || (a.file < b.file ? -1 : 1));
};

/**
 * A ranked outline of the project that fits a token budget: the files that matter most first, each with its most-used
 * functions and their signatures. `←3` is the number of callers. It replaces the first, expensive hour of exploring.
 */
export function repoMap(ctx: Ctx, options: MapOptions = {}): Answer {
  const budget = options.budget ?? 1500;
  const ranked = rankFiles(ctx, options.focus, options.includeTests ?? false);
  const meter = new Meter(ctx);
  const lines: string[] = [options.focus ? `Map of the project, centred on ${options.focus}:` : 'Map of the project, most central first (PageRank over calls and imports; ←N = callers):'];
  let used = estimateTokens(lines[0]);
  let shown = 0;
  for (const f of ranked) {
    const perFile = Math.max(2, Math.min(7, Math.floor((budget - used) / 120)));
    const head = `${f.file}${f.importedBy ? `  (imported by ${f.importedBy})` : ''}`;
    const body = f.symbols.slice(0, perFile).map((s) => `  ${signatureOf(ctx, s.node)}  L${s.node.loc!.startLine}${s.fanIn ? ` ←${s.fanIn}` : ''}`);
    const more = f.symbols.length > perFile ? [`  … ${f.symbols.length - perFile} more`] : [];
    const chunk = [head, ...body, ...more].join('\n');
    const cost = estimateTokens(chunk) + 1;
    if (used + cost > budget && shown > 0) break;
    lines.push(chunk);
    used += cost;
    shown += 1;
    meter.touch(f.file);
  }
  if (shown < ranked.length) lines.push(`… ${ranked.length - shown} more files. Pass focus (a folder, file or function) or a larger budget.`);
  if (ranked.length === 0) lines.push('No functions found.');
  return answer(lines.join('\n'), meter);
}

/** Every symbol in one file with its signature, lines and caller count: what opening the file would tell you, without the bodies. */
export function outline(ctx: Ctx, file: string): Answer {
  const meter = new Meter(ctx);
  const nodes = ctx.index.graph.nodes.filter((n) => isCode(n) && n.loc!.file === file).sort((a, b) => a.loc!.startLine - b.loc!.startLine || (a.id < b.id ? -1 : 1));
  if (nodes.length === 0) {
    const exists = ctx.index.byId.has(`file:${file}`);
    return answer(exists ? `${file}: no functions or classes found in it.` : `No scanned file at "${file}". Paths are relative to the project root.`, meter);
  }
  meter.touch(file);
  const total = ctx.source.text(file)?.split('\n').length;
  const imports = (ctx.index.out.get(`file:${file}`) ?? []).filter((e) => e.kind === 'imports').map((e) => e.to.replace(/^file:/, ''));
  const importedBy = (ctx.index.inn.get(`file:${file}`) ?? []).filter((e) => e.kind === 'imports').map((e) => e.from.replace(/^file:/, ''));
  const lines = [`${file}${total ? ` (${total} lines)` : ''}`];
  if (imports.length) lines.push(`imports: ${imports.slice(0, 12).join(', ')}${imports.length > 12 ? ` +${imports.length - 12}` : ''}`);
  if (importedBy.length) lines.push(`imported by: ${importedBy.slice(0, 8).join(', ')}${importedBy.length > 8 ? ` +${importedBy.length - 8}` : ''}`);
  for (const n of nodes) {
    const callers = n.kind === 'route' ? 0 : callersOf(ctx, n.id).length;
    lines.push(`L${n.loc!.startLine}-${n.loc!.endLine}  ${n.kind === 'route' ? `route ${n.name}` : signatureOf(ctx, n)}${callers ? `  ←${callers}` : ''}`);
  }
  return answer(lines.join('\n'), meter);
}

