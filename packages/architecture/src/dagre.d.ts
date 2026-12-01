// dagre ships no types and this package uses a small part of it.
declare module 'dagre' {
  interface Point {
    x: number;
    y: number;
  }
  interface NodeLabel {
    width: number;
    height: number;
    x?: number;
    y?: number;
  }
  interface EdgeLabel {
    width?: number;
    height?: number;
    labelpos?: string;
    x?: number;
    y?: number;
    points?: Point[];
  }
  namespace graphlib {
    class Graph {
      constructor(options?: { multigraph?: boolean; compound?: boolean; directed?: boolean });
      setGraph(label: Record<string, unknown>): this;
      graph(): { width?: number; height?: number };
      setDefaultEdgeLabel(fn: () => object): this;
      setNode(id: string, label: NodeLabel): this;
      node(id: string): NodeLabel;
      setEdge(v: string, w: string, label?: EdgeLabel, name?: string): this;
      edge(edge: { v: string; w: string; name?: string }): EdgeLabel;
    }
  }
  function layout(graph: graphlib.Graph): void;
  const dagre: { graphlib: typeof graphlib; layout: typeof layout };
  export default dagre;
}
