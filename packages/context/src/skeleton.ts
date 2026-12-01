import { ts } from 'ts-morph';
import type { GraphNode } from '@codeatlas/core';
import type { Ctx } from './symbols';

export interface Skeleton {
  /** Numbered lines kept, with `⋮ (n lines)` where code was folded away. */
  text: string;
  kept: number;
  total: number;
}

const KEEP_PY = /^\s*(if|elif|else|for|while|try|except|finally|with|match|case|return|raise|yield|async\s+(for|with)|def|class|assert)\b/;
const CALL_PY = /^\s*(await\s+)?[\w.[\]'"]+\(|^\s*[\w.,\s[\]]+\s*[+\-*/]?=\s*(await\s+)?[\w.[\]]+\(/;

/** Python: blocks are indentation, so the structure is in the lines themselves. Keeps headers, exits and calls. */
function pythonKept(lines: string[], start: number, end: number): Set<number> {
  const keep = new Set<number>([start]);
  let n = start + 1;
  // A docstring: keep its first line, skip the rest of it.
  const first = (lines[n - 1] ?? '').trim();
  const quote = /^("""|\'\'\')/.exec(first)?.[1];
  if (quote) {
    keep.add(n);
    const closedOnFirst = first.length >= 6 && first.slice(3).includes(quote);
    if (!closedOnFirst) while (n < end && !(lines[n] ?? '').includes(quote)) n += 1;
    n += closedOnFirst ? 1 : 2;
  }
  for (; n <= end; n += 1) {
    const t = lines[n - 1] ?? '';
    if (KEEP_PY.test(t) || CALL_PY.test(t)) keep.add(n);
  }
  return keep;
}

/** TypeScript and JavaScript: walks the syntax tree of one function and keeps the lines that say what it does. */
function scriptKept(text: string, file: string, start: number, end: number): Set<number> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx?$|\.[cm]js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const keep = new Set<number>([start, end]);
  const isCall = (e: ts.Node | undefined): boolean => {
    let x = e;
    while (x && (ts.isAwaitExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x))) x = x.expression;
    return Boolean(x && (ts.isCallExpression(x) || ts.isNewExpression(x)));
  };
  const visit = (node: ts.Node): void => {
    const first = lineOf(node.getStart(sf));
    if (first < start || first > end) {
      if (lineOf(node.getEnd()) >= start && first <= end) ts.forEachChild(node, visit);
      return;
    }
    if (ts.isIfStatement(node)) {
      keep.add(first);
      if (node.elseStatement) keep.add(lineOf(node.elseStatement.getStart(sf)));
    } else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)
      || ts.isSwitchStatement(node) || ts.isCaseClause(node) || ts.isDefaultClause(node) || ts.isTryStatement(node) || ts.isCatchClause(node)
      || ts.isReturnStatement(node) || ts.isThrowStatement(node) || ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      keep.add(first);
      if (ts.isTryStatement(node) && node.finallyBlock) keep.add(lineOf(node.finallyBlock.getStart(sf)));
    } else if (ts.isExpressionStatement(node) && isCall(node.expression)) {
      keep.add(first);
    } else if (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => isCall(d.initializer))) {
      keep.add(first);
    } else if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) && isCall(node.expression.right)) {
      keep.add(first);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return keep;
}

/**
 * A function with its body folded down to what it does: the declaration, every branch and loop header, the calls it
 * makes, and every way out (return, throw, break). Real line numbers are kept, so any folded part can be read with a
 * line range. Typically a third of the lines, and enough to decide whether the full code is needed.
 */
export function skeletonOf(ctx: Ctx, n: GraphNode): Skeleton | undefined {
  if (!n.loc) return undefined;
  const text = ctx.source.text(n.loc.file);
  if (text === undefined) return undefined;
  const lines = text.split('\n');
  const { startLine: start, endLine: end } = n.loc;
  let keep: Set<number>;
  try {
    keep = n.language === 'py' ? pythonKept(lines, start, end) : scriptKept(text, n.loc.file, start, end);
  } catch {
    return undefined;
  }
  const width = String(end).length;
  const out: string[] = [];
  let folded = 0;
  for (let i = start; i <= end; i += 1) {
    if (keep.has(i) && lines[i - 1]?.trim()) {
      if (folded) out.push(`${' '.repeat(width)} ⋮ (${folded} line${folded === 1 ? '' : 's'})`);
      folded = 0;
      out.push(`${String(i).padStart(width)} | ${lines[i - 1]}`);
    } else if (lines[i - 1]?.trim()) folded += 1;
  }
  if (folded) out.push(`${' '.repeat(width)} ⋮ (${folded} line${folded === 1 ? '' : 's'})`);
  return { text: out.join('\n'), kept: out.filter((l) => !l.includes('⋮')).length, total: end - start + 1 };
}
