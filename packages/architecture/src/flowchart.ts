import type { Diagram, DiagramEdge, DiagramNode } from './model';

/** A control-flow graph of one function, as plain data (built in `@codeatlas/context`, drawn here). */
export interface ControlFlow {
  name: string;
  file: string;
  nodes: Array<{ id: string; kind: 'start' | 'end' | 'step' | 'decision' | 'loop' | 'exit'; label: string; line: number }>;
  edges: Array<{ from: string; to: string; label?: string }>;
}

/** A function's control flow as a top-to-bottom flowchart: decisions and loops branch, exits (return, throw) end. */
export function flowchartDiagram(cfg: ControlFlow): Diagram {
  const kind = { start: 'terminal', end: 'terminal', exit: 'exit', step: 'step', decision: 'decision', loop: 'loop' } as const;
  const nodes: DiagramNode[] = cfg.nodes.map((n) => ({
    id: n.id,
    title: n.label,
    ...(n.line ? { subtitle: `line ${n.line}` } : {}),
    kind: kind[n.kind],
  }));
  const edges: DiagramEdge[] = cfg.edges.map((e) => ({ from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}), style: 'solid' }));
  return { type: 'graph', title: `${cfg.name}: control flow`, nodes, edges, direction: 'TB', legend: ['diamond: decision', 'loop: repeats', 'red end: return or throw'] };
}
