import type { Architecture } from '@codeatlas/architecture';
import { findingKey, findingSeverity, indexGraph, sourceLines, stableId, type EdgeKind, type Source, type Finding, type Graph, type GraphEdge, type GraphNode } from '@codeatlas/core';
import type { Changes } from './git';

export interface NodeRef {
  kind: string;
  name: string;
  file: string;
  line: number;
}

export interface Impact {
  name: string;
  file: string;
  line: number;
  status: 'added' | 'modified';
  /** Functions that can reach this one through calls, references or route handlers (3 hops). */
  callers: number;
  routes: string[];
  clientCalls: string[];
  files: number;
  score: number;
}

export type Severity = 'high' | 'medium' | 'info';

export interface ReviewComment {
  file: string;
  line: number;
  severity: Severity;
  title: string;
  body: string;
  snippet: string[];
}

export interface FileChange {
  file: string;
  status: 'added' | 'modified' | 'deleted';
  functionsAdded: number;
  functionsModified: number;
  functionsRemoved: number;
  newFindings: number;
}

export interface Review {
  version: 1;
  base: string;
  head: string;
  baseSha: string;
  headSha: string | null;
  summary: {
    filesChanged: number;
    functionsAdded: number;
    functionsModified: number;
    functionsRemoved: number;
    routesAdded: number;
    routesRemoved: number;
    clientCallsAdded: number;
    clientCallsRemoved: number;
    newFindings: number;
    resolvedFindings: number;
  };
  files: FileChange[];
  functions: { added: NodeRef[]; modified: NodeRef[]; removed: NodeRef[] };
  routes: { added: NodeRef[]; removed: NodeRef[] };
  clientCalls: { added: NodeRef[]; removed: NodeRef[] };
  newFindings: Finding[];
  resolvedFindings: Finding[];
  impact: Impact[];
  comments: ReviewComment[];
  diagram: string;
  /** The head architecture with every difference from base marked (see `diffArchitecture`). Set by `reviewRepo`. */
  architecture?: Architecture;
}

export interface Scan {
  graph: Graph;
  findings: Finding[];
}

export { stableId };

/** Nodes of the given kinds, keyed by stable id plus occurrence number (same name twice in a file). */
function keyed(graph: Graph, kinds: string[]): Map<string, GraphNode> {
  const groups = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    if (!kinds.includes(n.kind)) continue;
    const k = stableId(n.id);
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  const out = new Map<string, GraphNode>();
  for (const [k, list] of groups) {
    list.sort((a, b) => (a.loc?.startLine ?? 0) - (b.loc?.startLine ?? 0));
    list.forEach((n, i) => out.set(`${k}#${i}`, n));
  }
  return out;
}

const ref = (n: GraphNode): NodeRef => ({ kind: n.kind, name: n.name, file: n.loc?.file ?? n.name, line: n.loc?.startLine ?? 1 });
const byLocation = (a: NodeRef, b: NodeRef): number => (a.file + String(a.line).padStart(8, '0') < b.file + String(b.line).padStart(8, '0') ? -1 : 1);

const overlaps = (ranges: Array<[number, number]> | undefined, start: number, end: number): boolean =>
  (ranges ?? []).some(([a, b]) => a <= end && b >= start);

const REACH_KINDS: EdgeKind[] = ['calls', 'references', 'handles', 'http-calls'];
/** Keeps the blast radius of a hub function cheap to compute and readable in a report. */
const MAX_REACHED = 400;
const SEVERITY_ORDER: Severity[] = ['high', 'medium', 'info'];

function snippet(source: Source, file: string, line: number): string[] {
  const lines = sourceLines(source, file) ?? [];
  return lines.slice(Math.max(0, line - 2), line + 1).map((t, i) => `${Math.max(1, line - 1) + i}: ${t}`);
}

const severityOf = (f: Finding): Severity => ({ major: 'high', minor: 'medium', nitpick: 'info' } as const)[findingSeverity(f)];

export interface BuildInput {
  base: Scan;
  head: Scan;
  changes: Changes;
  baseRef: string;
  headRef: string;
  baseSha: string;
  headSha: string | null;
  /** The code of the head state, for the snippets under each comment. */
  headSource: Source;
}

export function buildReview(input: BuildInput): Review {
  const { base, head, changes, headSource } = input;

  // ---- what was added, removed, modified ----
  const baseFns = keyed(base.graph, ['function']);
  const headFns = keyed(head.graph, ['function']);
  const addedFns: GraphNode[] = [];
  const modifiedFns: GraphNode[] = [];
  const removedFns: GraphNode[] = [];
  for (const [k, n] of headFns) {
    if (!baseFns.has(k)) addedFns.push(n);
    else if (n.loc && overlaps(changes.lines.get(n.loc.file), n.loc.startLine, n.loc.endLine)) modifiedFns.push(n);
  }
  for (const [k, n] of baseFns) if (!headFns.has(k)) removedFns.push(n);

  const diffKind = (kind: string) => {
    const b = keyed(base.graph, [kind]);
    const h = keyed(head.graph, [kind]);
    return {
      added: [...h].filter(([k]) => !b.has(k)).map(([, n]) => n),
      removed: [...b].filter(([k]) => !h.has(k)).map(([, n]) => n),
    };
  };
  const routes = diffKind('route');
  const endpoints = diffKind('endpoint');

  // ---- findings introduced / resolved ----
  const baseKeys = new Set(base.findings.map(findingKey));
  const headKeys = new Set(head.findings.map(findingKey));
  const newFindings = head.findings.filter((f) => !baseKeys.has(findingKey(f)));
  const resolvedFindings = base.findings.filter((f) => !headKeys.has(findingKey(f)));

  // ---- blast radius of changed functions, computed on the head graph ----
  const headIndex = indexGraph(head.graph);
  const impact: Impact[] = [];
  const addedIds = new Set(addedFns.map((n) => n.id));
  const changed: Array<[GraphNode, 'added' | 'modified']> = [
    ...addedFns.map((n): [GraphNode, 'added'] => [n, 'added']),
    ...modifiedFns.map((n): [GraphNode, 'modified'] => [n, 'modified']),
  ];
  for (const [fn, status] of changed) {
    // Three hops between functions. Routes and client calls are pass-through steps on the way from a
    // handler to the code that triggers it, so they do not use up a hop.
    const reached = [
      fn,
      ...headIndex.reach(fn.id, { direction: 'callers', kinds: REACH_KINDS, hops: 3, passThrough: ['route', 'endpoint'], skip: (n) => n.kind === 'unknown', cap: MAX_REACHED }).reached.map((r) => r.node),
    ];
    // Only code that already existed is "at risk"; new helpers calling each other are not.
    const callers = reached.filter((n) => n.kind === 'function' && n.id !== fn.id && !addedIds.has(n.id)).length;
    const routeNames = reached.filter((n) => n.kind === 'route').map((n) => n.name).sort();
    const clientNames = reached.filter((n) => n.kind === 'endpoint').map((n) => n.name).sort();
    const files = new Set(reached.map((n) => (n.kind === 'file' ? n.name : n.loc?.file)).filter(Boolean));
    impact.push({
      name: fn.name,
      file: fn.loc?.file ?? '',
      line: fn.loc?.startLine ?? 1,
      status,
      callers,
      routes: routeNames,
      clientCalls: clientNames,
      files: files.size,
      score: callers + 5 * routeNames.length + 3 * clientNames.length,
    });
  }
  impact.sort((a, b) => b.score - a.score || (a.file + a.name < b.file + b.name ? -1 : 1));

  // ---- per-file walkthrough ----
  const fileSet = new Set<string>([...changes.lines.keys(), ...changes.added, ...changes.deleted]);
  for (const n of [...addedFns, ...modifiedFns, ...removedFns]) if (n.loc) fileSet.add(n.loc.file);
  const count = (list: GraphNode[], file: string): number => list.filter((n) => n.loc?.file === file).length;
  const files: FileChange[] = [...fileSet].sort().map((file) => ({
    file,
    status: changes.added.has(file) ? 'added' : changes.deleted.has(file) ? 'deleted' : 'modified',
    functionsAdded: count(addedFns, file),
    functionsModified: count(modifiedFns, file),
    functionsRemoved: count(removedFns, file),
    newFindings: newFindings.filter((f) => f.evidence.some((l) => l.file === file)).length,
  }));

  // ---- line-anchored comments ----
  const comments: ReviewComment[] = [];
  const add = (file: string, line: number, severity: Severity, title: string, body: string): void => {
    comments.push({ file, line, severity, title, body, snippet: snippet(headSource, file, line) });
  };

  for (const f of newFindings) {
    const at = f.evidence[0];
    if (!at) continue;
    add(at.file, at.startLine, severityOf(f), f.title, f.detail);
  }

  for (const r of routes.added) {
    const linked = head.graph.edges.filter((e) => e.kind === 'http-calls' && e.to === r.id).length;
    add(
      r.loc!.file,
      r.loc!.startLine,
      'info',
      `New route: ${r.name}`,
      linked > 0
        ? `${linked} client call(s) in the code reach this route.`
        : 'No client call in the scanned code reaches this route yet. It may be used by an external caller.',
    );
  }

  for (const imp of impact.filter((i) => i.status === 'modified' && (i.routes.length > 0 || i.callers >= 3)).slice(0, 8)) {
    const parts = [`${imp.callers} function(s) depend on it within 3 hops`];
    if (imp.routes.length) parts.push(`reaches route(s) ${imp.routes.slice(0, 4).join(', ')}`);
    if (imp.clientCalls.length) parts.push(`${imp.clientCalls.length} client call(s) end up here`);
    add(imp.file, imp.line, 'medium', `High-impact change: ${imp.name}`, `${parts.join('; ')}. Check callers still behave correctly.`);
  }

  const headSimple = new Set([...headFns.values()].map((n) => n.name.split('.').pop()));
  const unknownByName = new Map(head.graph.nodes.filter((n) => n.kind === 'unknown').map((n) => [n.name, n.id]));
  for (const gone of removedFns) {
    if (gone.name.includes('.') || headSimple.has(gone.name)) continue; // methods and moved functions are not tracked
    for (const [uname, uid] of unknownByName) {
      if (uname !== gone.name && !uname.endsWith(`.${gone.name}`)) continue;
      for (const e of head.graph.edges.filter((x) => x.kind === 'calls' && x.to === uid && x.evidence)) {
        add(
          e.evidence!.file,
          e.evidence!.startLine,
          'high',
          `Call to removed function: ${gone.name}`,
          `\`${gone.name}\` was removed by this change (it was defined in ${gone.loc?.file}), but this call to \`${uname}\` is still present.`,
        );
      }
    }
  }

  comments.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      (a.file + String(a.line).padStart(8, '0') < b.file + String(b.line).padStart(8, '0') ? -1 : 1),
  );

  return {
    version: 1,
    base: input.baseRef,
    head: input.headRef,
    baseSha: input.baseSha,
    headSha: input.headSha,
    summary: {
      filesChanged: files.length,
      functionsAdded: addedFns.length,
      functionsModified: modifiedFns.length,
      functionsRemoved: removedFns.length,
      routesAdded: routes.added.length,
      routesRemoved: routes.removed.length,
      clientCallsAdded: endpoints.added.length,
      clientCallsRemoved: endpoints.removed.length,
      newFindings: newFindings.length,
      resolvedFindings: resolvedFindings.length,
    },
    files,
    functions: {
      added: addedFns.map(ref).sort(byLocation),
      modified: modifiedFns.map(ref).sort(byLocation),
      removed: removedFns.map(ref).sort(byLocation),
    },
    routes: { added: routes.added.map(ref).sort(byLocation), removed: routes.removed.map(ref).sort(byLocation) },
    clientCalls: { added: endpoints.added.map(ref).sort(byLocation), removed: endpoints.removed.map(ref).sort(byLocation) },
    newFindings,
    resolvedFindings,
    impact: impact.slice(0, 25),
    comments: comments.slice(0, 80),
    diagram: diagram(head.graph, changed.map(([n]) => n)),
  };
}

/** Mermaid flowchart of changed functions, their direct callers and the routes they serve. */
function diagram(graph: Graph, changedFns: GraphNode[]): string {
  if (changedFns.length === 0) return '';
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const changedIds = new Set(changedFns.slice(0, 12).map((n) => n.id));
  const shown = new Set(changedIds);
  const edges: GraphEdge[] = [];
  for (const e of graph.edges) {
    if (!['calls', 'references', 'handles'].includes(e.kind)) continue;
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to || from.kind === 'unknown' || to.kind === 'unknown') continue;
    const touches = changedIds.has(e.from) || changedIds.has(e.to);
    if (!touches || shown.size >= 30) continue;
    if (from.kind === 'file') continue;
    shown.add(e.from);
    shown.add(e.to);
    edges.push(e);
  }
  const ids = new Map([...shown].map((id, i) => [id, `n${i}`]));
  const label = (n: GraphNode): string => n.name.replace(/["\n]/g, "'").slice(0, 40);
  const lines = ['flowchart LR'];
  for (const id of shown) {
    const n = byId.get(id)!;
    const open = n.kind === 'route' ? '{{' : '[';
    const close = n.kind === 'route' ? '}}' : ']';
    lines.push(`  ${ids.get(id)}${open}"${label(n)}"${close}`);
  }
  for (const e of edges) lines.push(`  ${ids.get(e.from)} ${e.kind === 'references' ? '-.->' : '-->'} ${ids.get(e.to)}`);
  lines.push('  classDef changed fill:#fde68a,stroke:#b45309,color:#1c1917');
  lines.push(`  class ${[...changedIds].map((id) => ids.get(id)).join(',')} changed`);
  return lines.join('\n');
}
