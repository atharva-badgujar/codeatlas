import { bm25, estimateTokens, entryPoints, historyEdges, level, relevance, selectWithinBudget, signatureOf, skeletonOf, words, type Candidate, type Ctx, type RelevanceOptions } from '@codeatlas/context';
import type { GraphNode } from '@codeatlas/core';
import type { Item } from './metrics';

/** A way of answering "which code is this task about?", as a ranked list with what each item costs to show. */
export interface Retriever {
  name: string;
  rank(ctx: Ctx, task: string): Item[];
  /** What it shows within one budget, when that is not just a prefix of the ranking (a packer that mixes signatures and bodies). */
  atBudget?(ctx: Ctx, task: string, budget: number): Item[];
}

const bodyCost = (ctx: Ctx, n: GraphNode): number => {
  const lines = ctx.source.text(n.loc!.file)?.split('\n') ?? [];
  return Math.max(1, estimateTokens(lines.slice(n.loc!.startLine - 1, n.loc!.endLine).join('\n')));
};

const codeIn = (ctx: Ctx, file: string): GraphNode[] =>
  ctx.index.graph.nodes.filter((n) => n.loc?.file === file && (n.kind === 'function' || n.kind === 'class')).sort((a, b) => a.loc!.startLine - b.loc!.startLine);

/**
 * What an agent does without help: grep the task's words, then read the matching files whole, most matches first.
 * Reading a file shows every function in it, so the first one carries the file's cost and the rest come free.
 */
export const grepRead: Retriever = {
  name: 'grep+read',
  rank(ctx, task) {
    const wanted = words(task);
    if (wanted.length === 0) return [];
    const res = wanted.map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi'));
    const files = ctx.index.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name);
    const scored: Array<{ file: string; hits: number; cost: number }> = [];
    for (const file of files) {
      const text = ctx.source.text(file);
      if (!text) continue;
      const hits = res.reduce((s, re) => s + (text.match(re)?.length ?? 0), 0);
      if (hits > 0) scored.push({ file, hits, cost: estimateTokens(text) });
    }
    scored.sort((a, b) => b.hits - a.hits || (a.file < b.file ? -1 : 1));
    const out: Item[] = [];
    for (const f of scored) {
      const nodes = codeIn(ctx, f.file);
      out.push({ id: `file:${f.file}`, cost: f.cost });
      for (const n of nodes) out.push({ id: n.id, cost: 0, within: `file:${f.file}` });
    }
    return out;
  },
};

/** The keyword matcher codeatlas has used so far, every match ranked, each shown as its body. */
export const keyword: Retriever = {
  name: 'keyword',
  rank(ctx, task) {
    return entryPoints(ctx, task, Number.MAX_SAFE_INTEGER).map(({ node }) => ({ id: node.id, cost: bodyCost(ctx, node) }));
  },
};

/** BM25F alone: names, declarations, doc comments, paths and body identifiers. */
export const lexical: Retriever = {
  name: 'bm25',
  rank(ctx, task) {
    return bm25(ctx, task).map(({ id }) => ({ id, cost: bodyCost(ctx, ctx.index.byId.get(id)!) }));
  },
};

/** BM25F fused with personalized PageRank seeded by its best matches. */
export const fused: Retriever = {
  name: 'bm25+ppr',
  rank(ctx, task) {
    return relevance(ctx, task).map(({ node }) => ({ id: node.id, cost: bodyCost(ctx, node) }));
  },
};

/**
 * The context packer agents get: relevance from bm25+ppr, then the budget optimizer picks a signature or the full code for
 * each candidate. A signature counts as finding the code (it names the place); the cost is what is shown.
 */
function packWith(name: string, options: (ctx: Ctx) => RelevanceOptions): Retriever {
  const rel = (ctx: Ctx, task: string) => relevance(ctx, task, options(ctx));
  return {
    name,
    rank(ctx, task) {
      return rel(ctx, task).map(({ node }) => ({ id: node.id, cost: bodyCost(ctx, node) }));
    },
    atBudget(ctx, task, budget) {
      const top = rel(ctx, task).slice(0, 30);
      if (top.length === 0) return [];
      const max = top[0].score;
      const cands: Candidate[] = top.map((r) => {
        const lines = ctx.source.text(r.node.loc!.file)?.split('\n') ?? [];
        const body = lines.slice(r.node.loc!.startLine - 1, r.node.loc!.endLine).join('\n');
        const sk = skeletonOf(ctx, r.node);
        return {
          id: r.node.id,
          relevance: r.score / max,
          levels: [
            level('signature', `- ${signatureOf(ctx, r.node)}  ${r.node.loc!.file}:${r.node.loc!.startLine}`, 0.35),
            ...(sk && sk.kept < sk.total * 0.75 ? [level('skeleton', sk.text, 0.7)] : []),
            level('body', body, 1),
          ],
        };
      });
      return selectWithinBudget(cands, budget).map((s) => ({ id: s.id, cost: s.level.cost }));
    },
  };
}

/**
 * The context packer agents get: relevance from bm25+ppr, then the budget optimizer picks a signature, skeleton or the
 * full code for each candidate. A signature counts as finding the code (it names the place); the cost is what is shown.
 */
export const packer: Retriever = packWith('pack', () => ({}));

/** The same, with co-change from git history (up to the task's parent commit) as extra graph edges. */
export const packerHistory: Retriever = packWith('pack+hist', (ctx) => ({ extraEdges: historyEdges(ctx) }));

export { bodyCost };
