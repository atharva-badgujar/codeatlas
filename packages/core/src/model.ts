export type Confidence = 'exact' | 'inferred' | 'heuristic';
/** `entity`: a table or collection the code reads or writes (named `store:name`, e.g. `sql:orders`, `prisma:user`). */
export type NodeKind = 'file' | 'function' | 'class' | 'route' | 'endpoint' | 'entity' | 'unknown';
/** `data`: code reads, writes or deletes an entity; the edge's label says which. */
export type EdgeKind = 'imports' | 'calls' | 'references' | 'handles' | 'http-calls' | 'data';
export type Language = 'ts' | 'js' | 'py';

export interface Loc {
  file: string;
  startLine: number;
  endLine: number;
}

export type MetaValue = string | number | boolean | string[];

export interface GraphNode {
  id: string;
  kind: NodeKind;
  name: string;
  loc?: Loc;
  language?: Language;
  /** Extra facts: exported, anonymous, decorators, method, path. */
  meta?: Record<string, MetaValue>;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  confidence: Confidence;
  evidence?: Loc;
  /** Short human label, e.g. "handler" or "middleware" on a `handles` edge. */
  label?: string;
}

export interface Graph {
  version: 1;
  root: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type FindingKind = 'import-cycle' | 'unused-function' | 'duplicate-code' | 'unmatched-endpoint' | 'auth-issue';
export type Certainty = 'certain' | 'likely' | 'possible';

export interface Finding {
  id: string;
  kind: FindingKind;
  /** Which check of its kind raised it (an `auth-issue` is one of several checks). Part of the finding's identity. */
  rule?: string;
  certainty: Certainty;
  title: string;
  /** Why this was flagged, in plain words. */
  detail: string;
  evidence: Loc[];
  nodeIds: string[];
  /** Context that changes how much a finding matters, e.g. `legacy` (retired folder) or `cross-app` (copies in separate apps). */
  tags?: string[];
}

/** What git history says about a project, as plain data (mined in `@codeatlas/history`, used everywhere else). */
export interface HistoryData {
  commits: number;
  /** The newest commit read. */
  head: string;
  /** file -> files that changed with it: confidence = P(other | this), lift > 1 means more than chance, commits = how often. */
  coChange: Record<string, Array<{ file: string; confidence: number; lift: number; commits: number }>>;
  /** file -> lines changed, weighted by recency. */
  churn: Record<string, number>;
  /** file -> commits whose message says fix, bug, revert... (newest first). */
  fixes: Record<string, Array<{ sha: string; subject: string; time: number }>>;
  /** file -> commits that touched it with at least one other file. */
  fileCommits: Record<string, number>;
}

/**
 * What actually ran, imported from coverage reports. Kept apart from the static graph: a line here was observed to run
 * (or not) when the report was made. `hash` is the file's content hash at import, so evidence for changed code is stale.
 */
export interface RuntimeEvidence {
  format: 'istanbul' | 'lcov' | 'coverage.py';
  importedAt: string;
  /** Commit the project was at when imported, when known. */
  commit?: string;
  files: Record<string, { hash: string; covered: number[]; uncovered: number[]; tests?: Record<string, number[]> }>;
}
