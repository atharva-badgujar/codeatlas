import type { Certainty, Finding, FindingKind, Graph, GraphEdge, GraphNode } from './model';

export * from './model';
export * from './cycles';
export * from './reach';
export * from './source';
export * from './sql';

export const fileId = (relPath: string): string => `file:${relPath}`;
export const functionId = (relPath: string, name: string, line: number): string =>
  `fn:${relPath}#${name}@${line}`;
export const classId = (relPath: string, name: string, line: number): string =>
  `class:${relPath}#${name}@${line}`;
export const routeId = (relPath: string, line: number, method: string, routePath: string): string =>
  `route:${relPath}:${line}:${method} ${routePath}`;
export const endpointId = (relPath: string, line: number, method: string, urlPath: string): string =>
  `endpoint:${relPath}:${line}:${method} ${urlPath}`;
export const unknownId = (text: string): string => `unknown:${text}`;
/** A table or collection. No line number: the same table is one node wherever it is used. */
export const entityId = (store: string, name: string): string => `entity:${store}:${name}`;

/** Node ids contain line numbers; drop them so the same code at a different line keeps its identity. */
export const stableId = (id: string): string =>
  id
    .replace(/@\d+$/, '')
    .replace(/^(route|endpoint):(.+?):\d+:((?:GET|POST|PUT|PATCH|DELETE|ALL|HEAD|OPTIONS) .*)$/, '$1:$2:$3');

const byKey = <T>(items: Array<[string, T]>): T[] =>
  items.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);

/** Merges graphs from different analyzers into one deterministic graph. */
export function mergeGraphs(root: string, graphs: Graph[]): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const g of graphs) {
    for (const n of g.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of g.edges) {
      // Data edges: reading and writing the same table are two facts.
      const key = `${e.kind}|${e.from}|${e.to}${e.kind === 'data' ? `|${e.label ?? ''}` : ''}`;
      if (!edges.has(key)) edges.set(key, e);
    }
  }
  return {
    version: 1,
    root,
    nodes: byKey([...nodes.entries()]),
    edges: byKey([...edges.entries()]),
  };
}

/** Most serious first. */
export const SEVERITIES = ['major', 'minor', 'nitpick'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * How much a finding matters, which is not the same as how sure the tool is. A certain duplicate is
 * certainly a duplicate, but still only a refactoring chance; a certain import cycle can break loading.
 */
const SEVERITY_BY_KIND: Record<FindingKind, Record<Certainty, Severity>> = {
  'import-cycle': { certain: 'major', likely: 'minor', possible: 'nitpick' },
  'unmatched-endpoint': { certain: 'major', likely: 'minor', possible: 'minor' },
  'unused-function': { certain: 'minor', likely: 'minor', possible: 'nitpick' },
  'duplicate-code': { certain: 'minor', likely: 'nitpick', possible: 'nitpick' },
  // Login and access bugs are the ones that let the wrong person in; only a guess that may be fine stays minor.
  'auth-issue': { certain: 'major', likely: 'major', possible: 'minor' },
};
export const findingSeverity = (f: Pick<Finding, 'kind' | 'certainty'> & { tags?: string[] }): Severity =>
  f.tags?.includes('legacy') ? 'nitpick' : (SEVERITY_BY_KIND[f.kind]?.[f.certainty] ?? 'nitpick');

/** Position in `SEVERITIES`: sort ascending to list the most serious findings first. */
export const severityRank = (f: Pick<Finding, 'kind' | 'certainty'> & { tags?: string[] }): number => SEVERITIES.indexOf(findingSeverity(f));

/**
 * Identity of a finding across two scans of the same project (before and after a change). Built from line-free node
 * ids, so moving code does not make a finding "new". A loop that exists only through lazy imports (the one `possible`
 * import cycle) is kept apart from load-time loops: becoming a real cycle is a change worth reporting.
 */
export const findingKey = (f: Pick<Finding, 'kind' | 'certainty' | 'nodeIds'> & { rule?: string }): string =>
  `${f.kind}${f.rule ? `.${f.rule}` : ''}${f.kind === 'import-cycle' && f.certainty === 'possible' ? '~' : ''}|${f.nodeIds.map(stableId).sort().join('|')}`;

/** Tests, mocks and fixtures-for-tests: code that exercises the project rather than being part of it. */
const TEST_PATH = /(^|\/)(tests?|__tests__|__testing__|__mocks__|test-?helpers|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)conftest\.py$/;
export const isTestPath = (relPath: string): boolean => TEST_PATH.test(relPath);

/** A folder or file name that says "this was replaced": findings inside it are clean-up work, not live problems. */
const LEGACY_SEGMENT = /^(superseded|deprecated|legacy|obsolete|archived?|backups?|old|_old|unused)$/i;
export const isLegacyPath = (relPath: string): boolean => {
  const parts = relPath.split('/');
  return parts.slice(0, -1).some((p) => LEGACY_SEGMENT.test(p)) || /(^|[._-])(old|bak|backup|deprecated)\.[a-z]+$/i.test(parts[parts.length - 1]);
};

/** Domains that are not "somewhere else on the internet": a call to them could hit this project's own server. */
export const isLocalHost = (host: string): boolean => /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:\d+)?$/i.test(host);

/** Folders that hold build output, dependencies or caches, never hand-written source. */
const IGNORED_DIR_NAMES = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', 'target',
  'vendor', 'storybook-static', '__pycache__', 'site-packages', '.venv', 'venv',
]);

/** `node_modules`, `dist`, and variants such as `ui-dist` or `dist-web`. */
export const isIgnoredDirName = (name: string): boolean =>
  IGNORED_DIR_NAMES.has(name) || /(^|[-_.])(dist|build)$/.test(name) || /^(dist|build)[-_.]/.test(name);

/**
 * True for minified or machine-generated code (bundler output, `.min.js`, generated headers).
 * Findings in such files are noise: nobody edits them, and a minifier reuses short names everywhere.
 */
export function looksGenerated(text: string, relPath: string): boolean {
  if (/\.min\.[cm]?js$/i.test(relPath)) return true;
  if (/@generated|DO NOT EDIT|Code generated by|auto-?generated (file|code)/i.test(text.slice(0, 600))) return true;
  if (text.length < 4000) return false;
  // Long string literals (embedded images, fixtures, certificates) are data, not code shape: measure without them.
  text = text.replace(/(["'`])(?:(?!\1)[^\\\n]|\\.){200,}\1/g, '""');
  let longest = 0;
  let lines = 1;
  let run = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
      run = 0;
    } else {
      run += 1;
      if (run > longest) longest = run;
    }
  }
  return longest > 1500 || text.length / lines > 250;
}

/** Normalises a URL or path literal to `/a/:param/b`, or undefined if it is not a path. */
export function normalizeUrlPath(raw: string): string | undefined {
  let s = raw.trim();
  const abs = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+(\/.*)?$/.exec(s);
  if (abs) s = abs[1] ?? '/';
  s = s.split('?')[0].split('#')[0];
  if (!s.startsWith('/')) return undefined;
  return s.replace(/\/+/g, '/');
}
