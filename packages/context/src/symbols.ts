import { indexGraph, type EdgeKind, type Graph, type GraphEdge, type GraphIndex, type GraphNode, type HistoryData, type RuntimeEvidence, type Source } from '@codeatlas/core';
import { estimateTokens, fmtTokens } from './tokens';

/** What every function here works on: the indexed graph, a way to read code, and what git history says when known. */
export interface Ctx {
  index: GraphIndex;
  source: Source;
  /** Co-change, churn and fixes from git (absent outside a repository or when not asked for). */
  history?: HistoryData;
  /** The commits that last touched a line range (git blame), for "earlier fixes in this code". */
  blame?: (file: string, start: number, end: number) => Set<string>;
  /** Imported coverage: what ran, observed rather than inferred. */
  evidence?: RuntimeEvidence;
}

export const makeCtx = (graph: Graph, source: Source, extra: Pick<Ctx, 'history' | 'blame' | 'evidence'> = {}): Ctx => ({ index: indexGraph(graph), source, ...extra });

/** The edge kinds that mean "depends on at run time". Imports are structure, not behaviour. */
export const RUN_EDGES: EdgeKind[] = ['calls', 'references', 'handles', 'http-calls'];

export const CODE_KINDS = new Set(['function', 'class', 'route']);
export const isCode = (n: GraphNode): boolean => CODE_KINDS.has(n.kind) && Boolean(n.loc);

export const where = (n: GraphNode): string => (n.loc ? `${n.loc.file}:${n.loc.startLine}${n.loc.endLine > n.loc.startLine ? `-${n.loc.endLine}` : ''}` : n.name);

const fileOf = (n: GraphNode): string | undefined => (n.kind === 'file' ? n.name : n.loc?.file);
export { fileOf };

/**
 * The declaration without its body: `login(req, res)`, `def parse(text: str) -> Doc`. Read from the source line(s), stopping at
 * the body's opening brace (or the colon that ends a Python `def`). At most four lines and 160 characters.
 */
export function signatureOf(ctx: Ctx, n: GraphNode): string {
  if (!n.loc) return n.name;
  if (n.meta?.anonymous) return n.name.length > 90 ? `${n.name.slice(0, 87)}...` : n.name;
  const lines = ctx.source.text(n.loc.file)?.split('\n');
  if (!lines) return n.name;
  const py = n.language === 'py';
  let text = '';
  let depth = 0; // (...) and [...]
  let literal = 0; // { ... } that belong to a type, such as Array<{ a: string }>, not to the body
  for (let i = n.loc.startLine - 1; i < Math.min(lines.length, n.loc.startLine + 3); i += 1) {
    const line = lines[i];
    for (let c = 0; c < line.length; c += 1) {
      const ch = line[c];
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth -= 1;
      else if (ch === '}' && literal > 0) literal -= 1;
      else if (depth <= 0 && literal === 0 && ch === '{') {
        // A brace right after `<`, `,`, `:`, `|`, `&` or `=` opens a type; any other opens the body.
        const before = `${text}${line.slice(0, c)}`.trimEnd().slice(-1);
        if (/[<,:|&=]/.test(before)) literal += 1;
        else return clip(`${text}${line.slice(0, c)}`);
      } else if (ch === '{' && (depth > 0 || literal > 0)) literal += depth > 0 ? 0 : 1;
      else if (depth <= 0 && literal === 0 && ((py && ch === ':' && /^\s*(#.*)?$/.test(line.slice(c + 1))) || (ch === '=' && line[c + 1] === '>'))) {
        return clip(`${text}${line.slice(0, c)}`);
      }
    }
    text += `${line.trim()} `;
    if (depth <= 0 && literal === 0) break; // the declaration ended on this line and its body starts elsewhere
  }
  return clip(text);
}

const clip = (s: string): string => {
  const one = s.replace(/\s+/g, ' ').trim().replace(/^export\s+(default\s+)?/, '').replace(/^async\s+(?=function)/, 'async ');
  return one.length > 160 ? `${one.slice(0, 157)}...` : one;
};

/** The distinct callers of a node over run-time edges, excluding itself. */
export function callersOf(ctx: Ctx, id: string): Array<{ node: GraphNode; edge: GraphEdge }> {
  const seen = new Set<string>();
  const out: Array<{ node: GraphNode; edge: GraphEdge }> = [];
  for (const edge of ctx.index.inn.get(id) ?? []) {
    const node = ctx.index.byId.get(edge.from);
    if (!node || edge.from === id || !RUN_EDGES.includes(edge.kind) || seen.has(edge.from)) continue;
    seen.add(edge.from);
    out.push({ node, edge });
  }
  return out;
}

export function calleesOf(ctx: Ctx, id: string): Array<{ node: GraphNode; edge: GraphEdge }> {
  const seen = new Set<string>();
  const out: Array<{ node: GraphNode; edge: GraphEdge }> = [];
  for (const edge of ctx.index.out.get(id) ?? []) {
    const node = ctx.index.byId.get(edge.to);
    if (!node || edge.to === id || !RUN_EDGES.includes(edge.kind) || node.kind === 'unknown' || seen.has(edge.to)) continue;
    seen.add(edge.to);
    out.push({ node, edge });
  }
  return out;
}

/**
 * Finds code by what a person or an agent would type, most exact reading first, and stops at the first that matches:
 * an id; `path/to/file.ts:name`; the exact name; the name ignoring case; a name that contains the text.
 */
export function resolve(ctx: Ctx, query: string): GraphNode[] {
  const q = query.trim();
  const byId = ctx.index.byId.get(q);
  if (byId) return [byId];
  const code = ctx.index.graph.nodes.filter(isCode);
  const colon = q.lastIndexOf(':');
  if (colon > 0) {
    const file = q.slice(0, colon);
    const name = q.slice(colon + 1);
    const hit = code.filter((n) => n.loc!.file === file && n.name === name);
    if (hit.length) return hit;
  }
  const exact = code.filter((n) => n.name === q);
  if (exact.length) return exact;
  const lower = q.toLowerCase();
  const loose = code.filter((n) => n.name.toLowerCase() === lower);
  if (loose.length) return loose;
  return code.filter((n) => n.name.toLowerCase().includes(lower)).sort((a, b) => a.name.length - b.name.length || (a.id < b.id ? -1 : 1)).slice(0, 8);
}

/** Lines of code listed for choosing between several matches. */
export function choices(ctx: Ctx, query: string, matches: GraphNode[]): string {
  return [`"${query}" matches ${matches.length} places. Ask again with one of:`, ...matches.slice(0, 8).map((n) => `- ${where(n)}  ${n.kind} ${n.name}  (use "${n.loc!.file}:${n.name}")`)].join('\n');
}

/** Whole-file text size, counted once per file: what reading those files outright would cost. */
export class Meter {
  private readonly files = new Set<string>();
  constructor(private readonly ctx: Ctx) {}
  touch(file: string | undefined): void {
    if (file) this.files.add(file);
  }
  get fileCount(): number {
    return this.files.size;
  }
  list(): string[] {
    return [...this.files].sort();
  }
  naive(): number {
    let sum = 0;
    for (const f of this.files) sum += estimateTokens(this.ctx.source.text(f) ?? '');
    return sum;
  }
}

export interface Answer {
  text: string;
  /** Estimated tokens in `text`. */
  tokens: number;
  /** Estimated tokens to read, whole, the files this answer draws on. */
  naive: number;
  files: number;
  /** Which files the answer draws on, so a batch can count each once. */
  fileList: string[];
}

/** Adds the one-line cost footer and counts. The footer only mentions the comparison when it is a real difference. */
export function answer(body: string, meter: Meter): Answer {
  const tokens = estimateTokens(body);
  const naive = meter.naive();
  const footer = naive > tokens * 1.3 ? `\n[~${fmtTokens(tokens)} tokens. Reading the ${meter.fileCount} files this draws on would be ~${fmtTokens(naive)}.]` : `\n[~${fmtTokens(tokens)} tokens]`;
  return { text: body + footer, tokens: tokens + estimateTokens(footer), naive, files: meter.fileCount, fileList: meter.list() };
}

