import { isTestPath } from '@codeatlas/core';
import { answer, choices, Meter, resolve, RUN_EDGES, where, type Answer, type Ctx } from './symbols';

const snippet = (ctx: Ctx, file: string, line: number): string => {
  const text = ctx.source.text(file)?.split('\n')[line - 1];
  return text ? text.trim().replace(/\s+/g, ' ').slice(0, 130) : '';
};

/**
 * Every place that uses a function (or imports a file), with the line of code at each. The structured answer to
 * "grep for this name": no matches inside comments or strings, no unrelated functions that share the name, and tests marked.
 */
export function usages(ctx: Ctx, query: string, limit = 25): Answer {
  const meter = new Meter(ctx);
  const asFile = ctx.index.byId.get(`file:${query.replace(/^\.\//, '')}`);
  const matches = asFile ? [asFile] : resolve(ctx, query);
  if (matches.length === 0) return answer(`Nothing named "${query}". Try codeatlas_find_symbol.`, meter);
  if (matches.length > 1) return answer(choices(ctx, query, matches), meter);
  const target = matches[0];
  const kinds = target.kind === 'file' ? ['imports'] : RUN_EDGES;
  const seen = new Set<string>();
  const rows: Array<{ file: string; line: number; by: string; test: boolean; text: string; weak: boolean }> = [];
  for (const edge of ctx.index.inn.get(target.id) ?? []) {
    if (!kinds.includes(edge.kind) || edge.from === target.id) continue;
    const from = ctx.index.byId.get(edge.from);
    const at = edge.evidence ?? from?.loc;
    if (!from || !at) continue;
    const key = `${at.file}:${at.startLine}:${edge.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ file: at.file, line: at.startLine, by: from.kind === 'file' ? '(module level)' : from.name, test: isTestPath(at.file), text: snippet(ctx, at.file, at.startLine), weak: edge.confidence === 'heuristic' });
  }
  rows.sort((a, b) => Number(a.test) - Number(b.test) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  meter.touch(target.loc?.file ?? (target.kind === 'file' ? target.name : undefined));
  const head = `${target.kind === 'file' ? 'Importers of' : 'Uses of'} ${target.name}  ${target.kind === 'file' ? target.name : where(target)}: ${rows.length}`;
  if (rows.length === 0) {
    return answer(`${head}\nNo uses found. ${target.kind === 'file' ? '' : 'Calls like obj.fn(), callbacks and dynamic calls are often not resolved, so search the text for the name before deleting it.'}`, meter);
  }
  const lines = [head];
  for (const r of rows.slice(0, limit)) {
    meter.touch(r.file);
    lines.push(`${r.file}:${r.line}  ${r.by}${r.test ? '  [test]' : ''}${r.weak ? '  [uncertain]' : ''}\n    ${r.text}`);
  }
  if (rows.length > limit) lines.push(`… ${rows.length - limit} more`);
  return answer(lines.join('\n'), meter);
}
