import { ts } from 'ts-morph';
import type { GraphNode } from '@codeatlas/core';
import type { ControlFlow } from '@codeatlas/architecture';
import { answer, choices, Meter, resolve, where, type Answer, type Ctx } from './symbols';
import { fileEvidence } from './observed';

/** A statement tree both languages are reduced to; the control-flow builder works on this alone. */
type Stmt =
  | { kind: 'simple'; label: string; line: number }
  | { kind: 'exit'; label: string; line: number }
  | { kind: 'break' | 'continue'; line: number }
  | { kind: 'if'; label: string; line: number; then: Stmt[]; else?: Stmt[] }
  | { kind: 'loop'; label: string; line: number; body: Stmt[] }
  | { kind: 'switch'; label: string; line: number; cases: Array<{ label: string; body: Stmt[] }> }
  | { kind: 'try'; line: number; body: Stmt[]; handler?: Stmt[]; final?: Stmt[] };

const short = (s: string, max = 52): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/* ---------------------------------------------------------------- TypeScript / JavaScript */

function fromScript(text: string, file: string, start: number, end: number): Stmt[] | undefined {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx?$|\.[cm]js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  let fn: ts.FunctionLikeDeclaration | undefined;
  const find = (n: ts.Node): void => {
    if (fn) return;
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)) && lineOf(n) >= start && lineOf(n) <= end && n.body) {
      fn = n;
      return;
    }
    ts.forEachChild(n, find);
  };
  find(sf);
  if (!fn?.body) return undefined;
  const text1 = (n: ts.Node): string => n.getText(sf).split('\n')[0];
  const block = (s: ts.Statement | undefined): Stmt[] => (!s ? [] : ts.isBlock(s) ? s.statements.flatMap(stmt) : stmt(s));
  const stmt = (s: ts.Statement): Stmt[] => {
    const line = lineOf(s);
    if (ts.isIfStatement(s)) return [{ kind: 'if', label: `if (${short(s.expression.getText(sf), 44)})`, line, then: block(s.thenStatement), ...(s.elseStatement ? { else: block(s.elseStatement) } : {}) }];
    if (ts.isForStatement(s) || ts.isForOfStatement(s) || ts.isForInStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      const head = ts.isDoStatement(s) ? `do … while (${short(s.expression.getText(sf), 36)})` : short(text1(s).replace(/\s*\{\s*$/, ''));
      return [{ kind: 'loop', label: head, line, body: block(s.statement) }];
    }
    if (ts.isSwitchStatement(s)) return [{ kind: 'switch', label: `switch (${short(s.expression.getText(sf), 40)})`, line, cases: s.caseBlock.clauses.map((c) => ({ label: ts.isCaseClause(c) ? short(c.expression.getText(sf), 24) : 'default', body: c.statements.flatMap(stmt) })) }];
    if (ts.isTryStatement(s)) return [{ kind: 'try', line, body: block(s.tryBlock), ...(s.catchClause ? { handler: block(s.catchClause.block) } : {}), ...(s.finallyBlock ? { final: block(s.finallyBlock) } : {}) }];
    if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) return [{ kind: 'exit', label: short(text1(s).replace(/;$/, '')), line }];
    if (ts.isBreakStatement(s)) return [{ kind: 'break', line }];
    if (ts.isContinueStatement(s)) return [{ kind: 'continue', line }];
    if (ts.isBlock(s)) return s.statements.flatMap(stmt);
    return [{ kind: 'simple', label: short(text1(s).replace(/;$/, '')), line }];
  };
  if (!ts.isBlock(fn.body)) return [{ kind: 'exit', label: `return ${short(fn.body.getText(sf), 44)}`, line: lineOf(fn.body) }];
  return fn.body.statements.flatMap(stmt);
}

/* ---------------------------------------------------------------- Python, from indentation */

interface Line { n: number; indent: number; text: string }

function fromPython(lines: string[], start: number, end: number): Stmt[] {
  const all: Line[] = [];
  let inDoc: string | undefined;
  for (let n = start + 1; n <= end; n += 1) {
    const raw = lines[n - 1] ?? '';
    const t = raw.trim();
    if (inDoc) { if (t.includes(inDoc)) inDoc = undefined; continue; }
    const q = /^("""|''')/.exec(t)?.[1];
    if (q) { if (!(t.length >= 6 && t.slice(3).includes(q))) inDoc = q; continue; }
    if (!t || t.startsWith('#')) continue;
    all.push({ n, indent: raw.length - raw.trimStart().length, text: t });
  }
  let i = 0;
  const parse = (indent: number): Stmt[] => {
    const out: Stmt[] = [];
    while (i < all.length && all[i].indent >= indent) {
      const l = all[i];
      if (l.indent > indent) { i += 1; continue; } // continuation lines of a statement
      i += 1;
      const body = (): Stmt[] => (i < all.length && all[i].indent > indent ? parse(all[i].indent) : []);
      const head = l.text.replace(/:\s*(#.*)?$/, '');
      if (/^if\b/.test(l.text)) {
        const node: Extract<Stmt, { kind: 'if' }> = { kind: 'if', label: short(head), line: l.n, then: body() };
        let tail = node;
        while (i < all.length && all[i].indent === indent && /^(elif|else)\b/.test(all[i].text)) {
          const e = all[i];
          i += 1;
          if (/^elif\b/.test(e.text)) {
            const next: Extract<Stmt, { kind: 'if' }> = { kind: 'if', label: short(e.text.replace(/^elif/, 'if').replace(/:\s*$/, '')), line: e.n, then: body() };
            tail.else = [next];
            tail = next;
          } else tail.else = body();
        }
        out.push(node);
      } else if (/^(for|while|async\s+for)\b/.test(l.text)) {
        out.push({ kind: 'loop', label: short(head), line: l.n, body: body() });
        if (i < all.length && all[i].indent === indent && /^else\b/.test(all[i].text)) { i += 1; out.push(...body()); }
      } else if (/^try\b/.test(l.text)) {
        const t: Extract<Stmt, { kind: 'try' }> = { kind: 'try', line: l.n, body: body() };
        while (i < all.length && all[i].indent === indent && /^(except|else|finally)\b/.test(all[i].text)) {
          const w = all[i].text;
          i += 1;
          const b = body();
          if (w.startsWith('except')) t.handler = [...(t.handler ?? []), ...b];
          else if (w.startsWith('finally')) t.final = b;
          else t.body.push(...b);
        }
        out.push(t);
      } else if (/^match\b/.test(l.text)) {
        const cases: Array<{ label: string; body: Stmt[] }> = [];
        const inner = i < all.length && all[i].indent > indent ? all[i].indent : -1;
        while (inner >= 0 && i < all.length && all[i].indent === inner && /^case\b/.test(all[i].text)) {
          const c = all[i];
          i += 1;
          cases.push({ label: short(c.text.replace(/^case\s+/, '').replace(/:\s*$/, ''), 24), body: i < all.length && all[i].indent > inner ? parse(all[i].indent) : [] });
        }
        out.push({ kind: 'switch', label: short(head), line: l.n, cases });
      } else if (/^(with|async\s+with)\b/.test(l.text)) {
        out.push({ kind: 'simple', label: short(head), line: l.n }, ...body());
      } else if (/^(return|raise)\b/.test(l.text)) {
        out.push({ kind: 'exit', label: short(l.text), line: l.n });
      } else if (/^break\b/.test(l.text)) out.push({ kind: 'break', line: l.n });
      else if (/^continue\b/.test(l.text)) out.push({ kind: 'continue', line: l.n });
      else if (/^(def|async\s+def|class)\b/.test(l.text)) {
        out.push({ kind: 'simple', label: short(head), line: l.n });
        body(); // a nested function's body is its own flow
      } else out.push({ kind: 'simple', label: short(l.text), line: l.n });
    }
    return out;
  };
  return all.length ? parse(all[0].indent) : [];
}

/* ---------------------------------------------------------------- the builder */

type Exit = { from: string; label?: string };

/**
 * Turns a statement tree into a control-flow graph. Straight-line statements merge into one step, decisions and loops
 * branch with labelled edges, return/throw go to an exit, break/continue go to the loop's exit or back to its head.
 */
function build(name: string, file: string, body: Stmt[], line: number): ControlFlow {
  const nodes: ControlFlow['nodes'] = [];
  const edges: ControlFlow['edges'] = [];
  let next = 0;
  const add = (kind: ControlFlow['nodes'][number]['kind'], label: string, at: number): string => {
    const id = `b${next++}`;
    nodes.push({ id, kind, label, line: at });
    return id;
  };
  const link = (from: Exit[], to: string): void => {
    for (const e of from) edges.push({ from: e.from, to, ...(e.label ? { label: e.label } : {}) });
  };
  const start = add('start', `${name}()`, line);
  const ends: Exit[] = [];
  // Breakable constructs, innermost last: `break` leaves the nearest one, `continue` returns to the nearest loop.
  const loops: Array<{ head?: string; breaks: Exit[] }> = [];

  const seq = (stmts: Stmt[], entry: Exit[]): Exit[] => {
    let open = entry;
    let step: { id: string; count: number } | undefined;
    for (const s of stmts) {
      if (open.length === 0) break; // unreachable after an exit
      if (s.kind === 'simple') {
        if (step) {
          step.count += 1;
          const node = nodes.find((x) => x.id === step!.id)!;
          node.label = `${node.label.replace(/ \(\+\d+\)$/, '')} (+${step.count})`;
          continue;
        }
        const id = add('step', s.label, s.line);
        link(open, id);
        open = [{ from: id }];
        step = { id, count: 0 };
        continue;
      }
      step = undefined;
      if (s.kind === 'exit') {
        const id = add('exit', s.label, s.line);
        link(open, id);
        ends.push({ from: id });
        open = [];
      } else if (s.kind === 'break' || s.kind === 'continue') {
        if (s.kind === 'break') loops[loops.length - 1]?.breaks.push(...open);
        else {
          const loop = [...loops].reverse().find((l) => l.head);
          if (loop) link(open, loop.head!);
        }
        open = [];
      } else if (s.kind === 'if') {
        const id = add('decision', s.label, s.line);
        link(open, id);
        const yes = seq(s.then, [{ from: id, label: 'yes' }]);
        const no = s.else ? seq(s.else, [{ from: id, label: 'no' }]) : [{ from: id, label: 'no' }];
        open = [...yes, ...no];
      } else if (s.kind === 'loop') {
        const id = add('loop', s.label, s.line);
        link(open, id);
        loops.push({ head: id, breaks: [] });
        const after = seq(s.body, [{ from: id, label: 'repeat' }]);
        link(after, id);
        const { breaks } = loops.pop()!;
        open = [{ from: id, label: 'done' }, ...breaks];
      } else if (s.kind === 'switch') {
        const id = add('decision', s.label, s.line);
        link(open, id);
        loops.push({ breaks: [] });
        open = s.cases.flatMap((c) => seq(c.body, [{ from: id, label: c.label }]));
        open.push(...loops.pop()!.breaks);
        if (!s.cases.some((c) => c.label === 'default' || c.label === '_')) open.push({ from: id, label: 'other' });
      } else if (s.kind === 'try') {
        const id = add('step', 'try', s.line);
        link(open, id);
        let out = seq(s.body, [{ from: id }]);
        if (s.handler) out = [...out, ...seq(s.handler, [{ from: id, label: 'error' }])];
        open = s.final ? seq(s.final, out) : out;
      }
    }
    return open;
  };

  const tail = seq(body, [{ from: start }]);
  const end = add('end', 'end', 0);
  link([...tail.map((t) => ({ ...t })), ...ends], end);
  return { name, file, nodes, edges };
}

/** The control flow of one function, or undefined when its code cannot be read. */
export function controlFlow(ctx: Ctx, n: GraphNode): ControlFlow | undefined {
  if (!n.loc) return undefined;
  const text = ctx.source.text(n.loc.file);
  if (text === undefined) return undefined;
  let body: Stmt[] | undefined;
  try {
    body = n.language === 'py' ? fromPython(text.split('\n'), n.loc.startLine, n.loc.endLine) : fromScript(text, n.loc.file, n.loc.startLine, n.loc.endLine);
  } catch {
    return undefined;
  }
  return body ? build(n.name, n.loc.file, body, n.loc.startLine) : undefined;
}

/** The flow as short text for an agent: one line per block, with where each edge goes. */
export function flowText(cfg: ControlFlow, mark?: (n: ControlFlow['nodes'][number]) => string): string {
  const out = new Map<string, string[]>();
  for (const e of cfg.edges) out.set(e.from, [...(out.get(e.from) ?? []), `${e.label ? `${e.label} → ` : '→ '}${e.to}`]);
  return cfg.nodes
    .map((n) => `${n.id.padEnd(4)}${n.kind === 'step' ? '' : `[${n.kind}] `}${n.label}${n.line ? `  L${n.line}` : ''}${mark?.(n) ?? ''}${out.has(n.id) ? `   ${out.get(n.id)!.join(' | ')}` : ''}`)
    .join('\n');
}

/** The control flow of a function as an answer: one line per block with its branches, then the McCabe number. */
export function flowReport(ctx: Ctx, query: string): Answer {
  const meter = new Meter(ctx);
  const m = resolve(ctx, query).filter((n) => n.kind === 'function');
  if (m.length === 0) return answer(`No function named "${query}".`, meter);
  if (m.length > 1) return answer(choices(ctx, query, m), meter);
  const n = m[0];
  meter.touch(n.loc?.file);
  const cfg = controlFlow(ctx, n);
  if (!cfg) return answer(`${where(n)}: the code could not be parsed.`, meter);
  const decisions = cfg.nodes.filter((x) => x.kind === 'decision' || x.kind === 'loop').length;
  const exits = cfg.nodes.filter((x) => x.kind === 'exit').length;
  const head = `Control flow of ${n.name}  ${where(n)}: ${cfg.nodes.length} blocks, ${decisions} decisions or loops, ${exits} exits, complexity ${cfg.edges.length - cfg.nodes.length + 2}.`;
  const ev = n.loc ? fileEvidence(ctx, n.loc.file) : { status: 'none' as const };
  const marks = ev.status === 'ok'
    ? (b: ControlFlow['nodes'][number]) => (b.kind === 'start' || b.kind === 'end' || !b.line ? '' : ev.covered.has(b.line) ? '  ✓ran' : ev.uncovered.has(b.line) ? '  ✗never ran' : '')
    : undefined;
  const note = ev.status === 'ok' ? '\n✓/✗ = ran / never ran in the imported coverage [observed]; unmarked blocks were not measured.' : ev.status === 'stale' ? '\n(coverage was imported for an older version of this file, so runs are not shown)' : '';
  return answer(`${head}\n${flowText(cfg, marks)}${note}`, meter);
}
