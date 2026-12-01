import crypto from 'node:crypto';
import { stableId, type FindingKind, type GraphNode, type Source } from '@codeatlas/core';

/** Stable across edits: built from line-free node ids, so an issue keeps its id while code moves around it. */
export const findingId = (kind: FindingKind, nodeIds: string[], rule?: string): string =>
  `${kind}:${crypto.createHash('sha1').update(`${rule ? `${rule}#` : ''}${nodeIds.map(stableId).sort().join('|')}`).digest('hex').slice(0, 10)}`;

export const JS_TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d[\w.]*|=>|[^\s\w]/g;
export const PY_TOKEN = /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[A-Za-z_]\w*|\d[\w.]*|[^\s\w]/g;

/** Code text read once per file, and the text of one function inside it. */
export function sourceTexts(source: Source) {
  const files = new Map<string, string>();
  const full = (file: string): string => {
    if (!files.has(file)) files.set(file, source.text(file) ?? ''); // unreadable means no text
    return files.get(file)!;
  };
  return {
    full,
    /** Exact character range when the analyzer recorded one (several functions may share a line); else whole lines. */
    functionText(n: GraphNode): string {
      if (!n.loc) return '';
      const { start, end } = n.meta ?? {};
      return typeof start === 'number' && typeof end === 'number'
        ? full(n.loc.file).slice(start, end)
        : full(n.loc.file).split('\n').slice(n.loc.startLine - 1, n.loc.endLine).join('\n');
    },
  };
}
