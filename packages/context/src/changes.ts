import { stableId, type GraphNode } from '@codeatlas/core';
import { callersOf, signatureOf, type Ctx } from './symbols';

export interface SignatureChange {
  name: string;
  file: string;
  line: number;
  before: string;
  after: string;
  /** Where it is called from now: these are the places to update. */
  callers: Array<{ name: string; file: string; line: number }>;
}

const norm = (s: string): string => s.replace(/\s+/g, '').replace(/,\)/g, ')');

/**
 * Functions that exist before and after an edit but whose declaration changed (parameters, return type, name of the
 * export keyword aside), with the callers in the new code. Changing a signature and missing a caller is the commonest way
 * an agent's edit breaks something the compiler or tests do not catch right away.
 */
export function signatureChanges(base: Ctx, head: Ctx): SignatureChange[] {
  const before = new Map<string, GraphNode>();
  for (const n of base.index.graph.nodes) if (n.kind === 'function' && n.loc) before.set(stableId(n.id), n);
  const out: SignatureChange[] = [];
  for (const n of head.index.graph.nodes) {
    if (n.kind !== 'function' || !n.loc) continue;
    const was = before.get(stableId(n.id));
    if (!was) continue;
    const a = signatureOf(base, was);
    const b = signatureOf(head, n);
    if (norm(a) === norm(b)) continue;
    out.push({
      name: n.name, file: n.loc.file, line: n.loc.startLine, before: a, after: b,
      callers: callersOf(head, n.id).map(({ node, edge }) => ({ name: node.kind === 'file' ? 'module' : node.name, file: (edge.evidence ?? node.loc)?.file ?? '', line: (edge.evidence ?? node.loc)?.startLine ?? 0 })).filter((c) => c.file),
    });
  }
  return out.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.line - y.line));
}
