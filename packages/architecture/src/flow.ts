import { indexGraph, type Graph, type GraphIndex, type GraphNode } from '@codeatlas/core';
import { componentId, isExcluded, locate } from './derive';
import type { CodeRef, Diagram, DiagramNode, SequenceStep } from './model';

const codeOf = (n: GraphNode): CodeRef | undefined => (n.loc ? { file: n.loc.file, startLine: n.loc.startLine, endLine: n.loc.endLine, name: n.name } : undefined);

export interface FlowOptions {
  /** Project name for the root container. Default: the last segment of the scanned folder. */
  name?: string;
  /** How many calls deep to follow a handler. Default 3. */
  depth?: number;
  /** Most steps drawn. Default 14. */
  maxSteps?: number;
  /** Most distinct callers drawn for the route. Default 3. */
  maxCallers?: number;
  /** An index of the graph, when the caller already has one: building it is the main cost of a flow. */
  index?: GraphIndex;
}

export interface FlowRoute {
  id: string;
  name: string;
  file: string;
  line: number;
}

const ACTOR = 'actor:caller';

/** The server routes of a project, in a stable order: the starting points for request-flow diagrams. */
export function listRoutes(graph: Graph): FlowRoute[] {
  return graph.nodes
    .filter((n): n is GraphNode & { loc: NonNullable<GraphNode['loc']> } => n.kind === 'route' && Boolean(n.loc) && !isExcluded(n.loc!.file))
    .map((n) => ({ id: n.id, name: n.name, file: n.loc.file, line: n.loc.startLine }))
    .sort((a, b) => (`${a.file}:${String(a.line).padStart(8, '0')}:${a.name}` < `${b.file}:${String(b.line).padStart(8, '0')}:${b.name}` ? -1 : 1));
}

const basename = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'project';

/**
 * What happens when a route is hit, as a sequence: who calls it (client code, over HTTP), which handler runs and what
 * that handler calls, with each step drawn between the components the code lives in. Built only from edges the scan
 * found. A call it could not resolve is not drawn.
 */
export function flowDiagram(graph: Graph, routeId: string, options: FlowOptions = {}): Diagram | undefined {
  const index = options.index ?? indexGraph(graph);
  const route = index.byId.get(routeId);
  if (!route || route.kind !== 'route' || !route.loc) return undefined;

  const project = options.name ?? basename(graph.root);
  const depth = options.depth ?? 3;
  const maxSteps = options.maxSteps ?? 14;
  const maxCallers = options.maxCallers ?? 3;

  const participants = new Map<string, DiagramNode>();
  const join = (file: string): string => {
    const place = locate(file);
    const id = componentId(place.container, place.component);
    if (!participants.has(id)) {
      const container = place.container === '.' ? project : place.container;
      const title = place.component === '(root)' ? container : `${container} / ${place.component}`;
      participants.set(id, { id, title, kind: 'participant' });
    }
    return id;
  };

  const steps: SequenceStep[] = [];
  const seen = new Set<string>();
  const add = (step: SequenceStep): void => {
    const key = `${step.from}|${step.to}|${step.label}`;
    if (seen.has(key) || steps.length >= maxSteps) return;
    seen.add(key);
    steps.push(step);
  };

  const routeParticipant = join(route.loc.file);

  // Callers: client code whose call to a URL was linked to this route.
  const callers: Array<{ from: string; label: string }> = [];
  for (const link of index.inn.get(route.id) ?? []) {
    const endpoint = index.byId.get(link.from);
    if (link.kind !== 'http-calls' || endpoint?.kind !== 'endpoint') continue;
    for (const call of index.inn.get(endpoint.id) ?? []) {
      const caller = index.byId.get(call.from);
      const file = caller && (caller.kind === 'file' ? caller.name : caller.loc?.file);
      if (call.kind === 'http-calls' && file && !isExcluded(file)) callers.push({ from: file, label: endpoint.name });
    }
  }
  callers.sort((a, b) => (`${a.from}|${a.label}` < `${b.from}|${b.label}` ? -1 : 1));
  if (callers.length === 0) {
    participants.set(ACTOR, { id: ACTOR, title: 'Caller', kind: 'participant' });
    add({ from: ACTOR, to: routeParticipant, label: route.name, kind: 'http', code: codeOf(route) });
  }
  const callerFiles = new Set<string>();
  for (const c of callers) {
    if (callerFiles.size >= maxCallers && !callerFiles.has(c.from)) continue;
    callerFiles.add(c.from);
    add({ from: join(c.from), to: routeParticipant, label: c.label, kind: 'http', code: codeOf(route) });
  }

  // Handlers and middleware, then everything they call.
  for (const link of index.out.get(route.id) ?? []) {
    const handler = index.byId.get(link.to);
    if (link.kind !== 'handles' || handler?.kind !== 'function' || !handler.loc) continue;
    let origin = routeParticipant;
    if (handler.meta?.anonymous !== true) {
      const target = join(handler.loc.file);
      add({ from: routeParticipant, to: target, label: `${handler.name}()${link.label === 'middleware' ? ' [middleware]' : ''}`, kind: 'call', code: codeOf(handler) });
      origin = target;
    }
    const { reached } = index.reach(handler.id, { direction: 'callees', kinds: ['calls'], hops: depth, skip: (n) => n.kind !== 'function' || !n.loc || isExcluded(n.loc.file) });
    for (const r of reached) {
      const caller = index.byId.get(r.edge.from);
      const from = caller?.loc && caller.id !== handler.id ? join(caller.loc.file) : origin;
      const to = join(r.node.loc!.file);
      // Calls inside one component are noise beyond the first step.
      if (from === to && r.hops > 1) continue;
      add({ from, to, label: `${r.node.name}()`, kind: 'call', code: codeOf(r.node) });
    }
  }

  // Left to right in the order they first take part, so the caller comes first.
  const order: string[] = [];
  for (const s of steps) for (const id of [s.from, s.to]) if (!order.includes(id)) order.push(id);
  if (order.length === 0) order.push(routeParticipant);
  return { type: 'sequence', title: route.name, participants: order.map((id) => participants.get(id)!), steps };
}
