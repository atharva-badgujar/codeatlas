import type { Language } from '@codeatlas/core';

/** What a container does, judged from the routes and client calls found in it. */
export type ContainerKind = 'backend' | 'client' | 'library';

/** A folder inside a container (a module): the unit the component view is drawn with. */
/** What a review changed about an element: present in head only, base only, or both with different contents. */
export type Change = 'added' | 'removed' | 'modified';

export interface Component {
  id: string;
  name: string;
  /** Path relative to the project root. */
  path: string;
  files: number;
  functions: number;
  /** Open findings with evidence in this component. */
  findings: number;
  change?: Change;
}

/** A separately built or deployed part of the project: an app, a service or a shared library. */
export interface Container {
  id: string;
  name: string;
  path: string;
  kind: ContainerKind;
  languages: Language[];
  files: number;
  functions: number;
  routes: number;
  endpoints: number;
  findings: number;
  components: Component[];
  change?: Change;
}

export type ExternalKind = 'datastore' | 'broker' | 'external-api';

/** Something the project talks to but does not contain. */
export interface External {
  id: string;
  name: string;
  kind: ExternalKind;
  /** Where the scan saw it: the dependency file that declares it, or a client call. Nothing here is guessed. */
  evidence: string;
  change?: Change;
}

/** `imports`: code in one place imports code in another. `http`: a client call reaches a server route. `uses`: a declared dependency. */
export type RelationKind = 'imports' | 'http' | 'uses';

export interface Relation {
  from: string;
  to: string;
  kind: RelationKind;
  count: number;
  /** Up to five sample routes (for `http`) or files (for `imports`), sorted. */
  examples: string[];
  /** True when both ends sit in the same import cycle. */
  cycle: boolean;
  change?: Change;
}

export interface Architecture {
  name: string;
  containers: Container[];
  externals: External[];
  /** Between containers, and from containers to externals. */
  relations: Relation[];
  /** Between components, across container borders too. */
  componentRelations: Relation[];
}

export type DiagramNodeKind = 'container' | 'component' | 'datastore' | 'broker' | 'external-api' | 'outside' | 'participant' | 'terminal' | 'exit' | 'step' | 'decision' | 'loop';

export interface DiagramNode {
  id: string;
  title: string;
  subtitle?: string;
  kind: DiagramNodeKind;
  /** Short flag shown on the node, such as "2 findings". */
  badge?: string;
  change?: Change;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  style: 'solid' | 'dashed';
  /** Drawn in the warning colour: used for import cycles. */
  warn?: boolean;
  change?: Change;
}

/** A stretch of source code, for showing the code behind a diagram element. */
export interface CodeRef {
  file: string;
  startLine: number;
  endLine: number;
  name: string;
}

export interface SequenceStep {
  from: string;
  to: string;
  label: string;
  /** `http` crosses the network; `call` is a function call. */
  kind: 'http' | 'call';
  /** The code that runs at this step: the route for an HTTP step, the called function for a call. */
  code?: CodeRef;
}

/** What every renderer draws. Renderers know nothing about graphs, files or findings. */
export type Diagram =
  | { type: 'graph'; title: string; nodes: DiagramNode[]; edges: DiagramEdge[]; /** Replaces the default line-style key under an SVG. */ legend?: string[]; /** Layout direction; left-to-right unless set. */ direction?: 'LR' | 'TB' }
  | { type: 'sequence'; title: string; participants: DiagramNode[]; steps: SequenceStep[] };
