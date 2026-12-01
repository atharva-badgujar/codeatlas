import type { EdgeKind, Graph, GraphEdge, GraphNode, NodeKind } from './model';

export type ReachDirection = 'callers' | 'callees' | 'both';

export interface ReachOptions {
  /** `callers` follows edges backwards, `callees` forwards. `both` visits callees first, then callers, for each node. */
  direction: ReachDirection;
  /** Only edges of these kinds are followed. */
  kinds: Iterable<EdgeKind>;
  /** How many steps away from the start to look. */
  hops: number;
  /**
   * Node kinds that are passed through without using up a hop. A route sits between the client call that
   * triggers it and the handler it runs, so it is part of the same step, not a step of its own.
   */
  passThrough?: Iterable<NodeKind>;
  /** Nodes the walk must neither report nor continue through. Nodes missing from the graph are always skipped. */
  skip?: (node: GraphNode) => boolean;
  /** Stop after this many reached nodes (the start is not counted); the rest are counted in `truncated`. */
  cap?: number;
}

export interface Reached {
  node: GraphNode;
  /** The edge the node was first reached through. */
  edge: GraphEdge;
  /** 1 for a direct neighbour. Pass-through nodes share the hop of the node that led to them. */
  hops: number;
  /** Which way `edge` was followed: `callers` means the node depends on its predecessor. */
  direction: Exclude<ReachDirection, 'both'>;
}

export interface Reach {
  start: GraphNode | undefined;
  /** In breadth-first order, so nearer nodes come first. Never contains the start. */
  reached: Reached[];
  /** Nodes that qualified but were left out because of `cap`. */
  truncated: number;
}

/** Adjacency lookup over a graph, built once. */
export interface GraphIndex {
  readonly graph: Graph;
  readonly byId: ReadonlyMap<string, GraphNode>;
  /** Edges leaving a node, in graph order. */
  readonly out: ReadonlyMap<string, GraphEdge[]>;
  /** Edges arriving at a node, in graph order. */
  readonly inn: ReadonlyMap<string, GraphEdge[]>;
  /** Breadth-first walk from `startId` along the chosen edge kinds. Deterministic: same graph, same answer. */
  reach(startId: string, options: ReachOptions): Reach;
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

export function indexGraph(graph: Graph): GraphIndex {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, GraphEdge[]>();
  const inn = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) {
    push(out, e.from, e);
    push(inn, e.to, e);
  }

  const reach = (startId: string, options: ReachOptions): Reach => {
    const kinds = new Set(options.kinds);
    const through = new Set(options.passThrough ?? []);
    const cap = options.cap ?? Infinity;
    const reached: Reached[] = [];
    const seen = new Set([startId]);
    let truncated = 0;
    let frontier = [startId];

    for (let hop = 1; hop <= options.hops; hop += 1) {
      const next: string[] = [];
      const queue = [...frontier];
      for (let q = 0; q < queue.length; q += 1) {
        const id = queue[q];
        const steps: Array<[GraphEdge, string, Reached['direction']]> = [
          ...(options.direction !== 'callers' ? (out.get(id) ?? []).map((e): [GraphEdge, string, Reached['direction']] => [e, e.to, 'callees']) : []),
          ...(options.direction !== 'callees' ? (inn.get(id) ?? []).map((e): [GraphEdge, string, Reached['direction']] => [e, e.from, 'callers']) : []),
        ];
        for (const [edge, otherId, direction] of steps) {
          const node = byId.get(otherId);
          if (!kinds.has(edge.kind) || seen.has(otherId) || !node || options.skip?.(node)) continue;
          if (reached.length >= cap) {
            truncated += 1;
            continue;
          }
          seen.add(otherId);
          reached.push({ node, edge, hops: hop, direction });
          (through.has(node.kind) ? queue : next).push(otherId);
        }
      }
      frontier = next;
    }
    return { start: byId.get(startId), reached, truncated };
  };

  return { graph, byId, out, inn, reach };
}
