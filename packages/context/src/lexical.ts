import type { GraphNode } from '@codeatlas/core';
import { isCode, signatureOf, type Ctx } from './symbols';

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'with', 'add', 'make', 'fix', 'fixes', 'fixed', 'change', 'update', 'use', 'when', 'that', 'this', 'it', 'is', 'be', 'from', 'into', 'how', 'why', 'what', 'where', 'new', 'all', 'not', 'so', 'should', 'does', 'can', 'are', 'was', 'were', 'has', 'have', 'its', 'by', 'as', 'at', 'if', 'then', 'else', 'return', 'const', 'let', 'var', 'function', 'def', 'self', 'this', 'true', 'false', 'null', 'undefined', 'none', 'async', 'await', 'export', 'import', 'require', 'string', 'number']);

/** A light, deterministic suffix stemmer: enough to match "invoices"/"invoice", "hashing"/"hash", "created"/"create". */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('sses')) return w.slice(0, -2);
  // "-es" is a plural ending only after a hissing sound (boxes, matches); elsewhere the e belongs to the word (invoices).
  if (/(s|x|z|ch|sh)es$/.test(w) && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length >= 6) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length >= 5) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

/** Identifier-aware tokens: camelCase, PascalCase, snake_case, kebab-case and digits split, lowercased, stemmed, filler dropped. */
export function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

/** The comment just above a declaration (JSDoc, // lines, # lines), or a Python docstring's first lines. */
export function leadingDoc(ctx: Ctx, n: GraphNode): string {
  if (!n.loc) return '';
  const lines = ctx.source.text(n.loc.file)?.split('\n');
  if (!lines) return '';
  const out: string[] = [];
  for (let i = n.loc.startLine - 2; i >= 0 && out.length < 12; i -= 1) {
    const t = lines[i].trim();
    if (/^(\/\/|\/\*|\*|#)/.test(t)) out.unshift(t.replace(/^(\/\*\*?|\*\/|\*|\/\/+|#+)\s?/, ''));
    else if (t.startsWith('@')) continue; // decorators
    else break;
  }
  if (n.language === 'py') {
    const body = lines.slice(n.loc.startLine, Math.min(lines.length, n.loc.startLine + 6)).join('\n');
    const m = /^\s*(?:"""|''')([\s\S]*?)(?:"""|'''|$)/.exec(body);
    if (m) out.push(m[1]);
  }
  return out.join(' ');
}

/** Fields of a code document, with how much a match in each counts. */
export const FIELDS = { name: 3, signature: 1.5, doc: 1, path: 1, body: 0.4 } as const;
type Field = keyof typeof FIELDS;

interface Doc {
  id: string;
  tf: Record<Field, Map<string, number>>;
  len: Record<Field, number>;
}

export interface LexicalIndex {
  docs: Doc[];
  df: Map<string, number>;
  avg: Record<Field, number>;
}

const cache = new WeakMap<Ctx, LexicalIndex>();

const count = (words: string[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const w of words) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
};

/** One document per function, class and route: its name, declaration, doc comment, path and the identifiers in its body. */
export function lexicalIndex(ctx: Ctx): LexicalIndex {
  const hit = cache.get(ctx);
  if (hit) return hit;
  const docs: Doc[] = [];
  const df = new Map<string, number>();
  const sums: Record<Field, number> = { name: 0, signature: 0, doc: 0, path: 0, body: 0 };
  const code = ctx.index.graph.nodes.filter(isCode).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const n of code) {
    const lines = ctx.source.text(n.loc!.file)?.split('\n') ?? [];
    const body = lines.slice(n.loc!.startLine, Math.min(n.loc!.endLine, n.loc!.startLine + 400)).join('\n');
    const fields: Record<Field, string[]> = {
      name: tokens(n.name),
      signature: tokens(n.kind === 'route' ? n.name : signatureOf(ctx, n)),
      doc: tokens(`${typeof n.meta?.doc === 'string' ? n.meta.doc : ''} ${leadingDoc(ctx, n)}`),
      path: tokens(n.loc!.file.replace(/\.[^.]+$/, '')),
      body: tokens(body),
    };
    const tf = {} as Doc['tf'];
    const len = {} as Doc['len'];
    const seen = new Set<string>();
    for (const f of Object.keys(FIELDS) as Field[]) {
      tf[f] = count(fields[f]);
      len[f] = fields[f].length;
      sums[f] += fields[f].length;
      for (const w of fields[f]) seen.add(w);
    }
    for (const w of seen) df.set(w, (df.get(w) ?? 0) + 1);
    docs.push({ id: n.id, tf, len });
  }
  const N = Math.max(1, docs.length);
  const avg = Object.fromEntries((Object.keys(FIELDS) as Field[]).map((f) => [f, sums[f] / N || 1])) as Record<Field, number>;
  const index = { docs, df, avg };
  cache.set(ctx, index);
  return index;
}

/**
 * BM25F (Robertson & Zaragoza): each field's term frequency is length-normalised and weighted, summed into one
 * pseudo-frequency, then saturated once with k1. Rare words count more (idf). Returns matches, best first, with the
 * query words each one matched.
 */
export function bm25(ctx: Ctx, query: string, k1 = 1.2, b = 0.75): Array<{ id: string; score: number; matched: string[] }> {
  const q = [...new Set(tokens(query))];
  if (q.length === 0) return [];
  const { docs, df, avg } = lexicalIndex(ctx);
  const N = docs.length;
  const out: Array<{ id: string; score: number; matched: string[] }> = [];
  for (const d of docs) {
    let score = 0;
    const matched: string[] = [];
    for (const t of q) {
      let tf = 0;
      for (const f of Object.keys(FIELDS) as Field[]) {
        const raw = d.tf[f].get(t);
        if (raw) tf += (FIELDS[f] * raw) / (1 - b + (b * d.len[f]) / avg[f]);
      }
      if (tf === 0) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += (idf * tf) / (k1 + tf);
      matched.push(t);
    }
    if (score > 0) out.push({ id: d.id, score, matched });
  }
  return out.sort((a, b2) => b2.score - a.score || (a.id < b2.id ? -1 : 1));
}
