import {
  isTestPath,
  stronglyConnected,
  type Finding,
  type Graph,
  type GraphNode,
  type Language,
  type Source,
} from '@codeatlas/core';
import type { Architecture, Component, Container, ContainerKind, External, Relation, RelationKind } from './model';
import { TECH, mentionsPythonPackage, npmDependencies } from './tech';

/** Folders that hold several separately built parts (`packages/web`, `apps/api`): the part is the container. */
const WORKSPACE_DIRS = new Set(['packages', 'apps', 'services', 'libs', 'modules', 'plugins', 'projects']);
/** Test code and sample projects used as test data are not part of the architecture. */
export const isExcluded = (file: string): boolean => isTestPath(file) || /(^|\/)(fixtures?|__fixtures__|testdata|test-data)\//.test(file);

const ROOT = '.';
const ROOT_COMPONENT = '(root)';
const MAX_EXAMPLES = 5;

export interface Place {
  /** Path of the container relative to the project root (`.` for the root itself). */
  container: string;
  /** Name of the component inside it: the first folder below the container, ignoring `src`. */
  component: string;
}

/**
 * Where a file sits in the architecture, from its path alone. `client/src/api.ts` is component `(root)` of container
 * `client`; `packages/web/src/ui/Button.tsx` is component `ui` of container `packages/web`. A top-level `src/` folder
 * belongs to the project root, so a single-app repository is one container split into components.
 */
export function locate(file: string): Place {
  const parts = file.split('/');
  let container = ROOT;
  let rest = parts;
  if (parts.length > 2 && WORKSPACE_DIRS.has(parts[0])) {
    container = `${parts[0]}/${parts[1]}`;
    rest = parts.slice(2);
  } else if (parts.length > 1 && parts[0] !== 'src') {
    container = parts[0];
    rest = parts.slice(1);
  }
  if (rest.length > 1 && rest[0] === 'src') rest = rest.slice(1);
  return { container, component: rest.length > 1 ? rest[0] : ROOT_COMPONENT };
}

export const containerId = (path: string): string => `container:${path}`;
export const componentId = (container: string, component: string): string => `component:${container}/${component}`;

/** Findings per container and component id. A finding counts once for each container and component that holds some of its evidence. */
function countFindings(findings: Finding[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const f of findings) {
    const ids = new Set<string>();
    for (const l of f.evidence) {
      if (isExcluded(l.file)) continue;
      const p = locate(l.file);
      ids.add(containerId(p.container));
      ids.add(componentId(p.container, p.component));
    }
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** The same architecture with its finding counts recomputed for another set of findings, such as only the ones still open. */
export function applyFindings(arch: Architecture, findings: Finding[]): Architecture {
  const counts = countFindings(findings);
  return {
    ...arch,
    containers: arch.containers.map((c) => ({
      ...c,
      findings: counts.get(c.id) ?? 0,
      components: c.components.map((k) => ({ ...k, findings: counts.get(k.id) ?? 0 })),
    })),
  };
}

export interface DeriveOptions {
  /** Name of the project in diagrams. Default: the last segment of the scanned folder. */
  name?: string;
}

interface Tally {
  files: number;
  functions: number;
  routes: number;
  endpoints: number;
  languages: Set<Language>;
}
const emptyTally = (): Tally => ({ files: 0, functions: 0, routes: 0, endpoints: 0, languages: new Set() });

function bump(tally: Tally, node: GraphNode): void {
  if (node.kind === 'file') tally.files += 1;
  else if (node.kind === 'function') tally.functions += 1;
  else if (node.kind === 'route') tally.routes += 1;
  else if (node.kind === 'endpoint') tally.endpoints += 1;
  if (node.language) tally.languages.add(node.language);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const basename = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'project';

interface RelationAcc {
  from: string;
  to: string;
  kind: RelationKind;
  count: number;
  examples: Set<string>;
}

function collectRelations(): { add: (kind: RelationKind, from: string, to: string, example?: string) => void; finish: () => Relation[] } {
  const all = new Map<string, RelationAcc>();
  return {
    add(kind, from, to, example) {
      const key = `${kind}|${from}|${to}`;
      const acc = all.get(key) ?? { from, to, kind, count: 0, examples: new Set<string>() };
      acc.count += 1;
      if (example) acc.examples.add(example);
      all.set(key, acc);
    },
    finish() {
      const list = [...all.values()].sort((a, b) => byText(`${a.kind}|${a.from}|${a.to}`, `${b.kind}|${b.from}|${b.to}`));
      // Two ends in the same import cycle: the relation is part of a loop.
      const succ = new Map<string, string[]>();
      for (const r of list) if (r.kind === 'imports' && r.from !== r.to) succ.set(r.from, [...(succ.get(r.from) ?? []), r.to]);
      const loopId = new Map<string, number>();
      stronglyConnected([...succ.keys(), ...[...succ.values()].flat()], (id) => succ.get(id) ?? [])
        .filter((c) => c.length >= 2)
        .forEach((c, i) => c.forEach((id) => loopId.set(id, i)));
      return list.map((r) => ({
        from: r.from,
        to: r.to,
        kind: r.kind,
        count: r.count,
        examples: [...r.examples].sort(byText).slice(0, MAX_EXAMPLES),
        cycle: r.kind === 'imports' && loopId.has(r.from) && loopId.get(r.from) === loopId.get(r.to),
      }));
    },
  };
}

/**
 * Builds the architecture of a scanned project: containers (apps, services, libraries), their components, what they
 * talk to outside the project, and how they depend on each other. Deterministic, and every statement comes from the graph
 * or from a declared dependency; nothing is guessed. Test code is left out.
 */
export function deriveArchitecture(graph: Graph, findings: Finding[], source: Source, options: DeriveOptions = {}): Architecture {
  const name = options.name ?? basename(graph.root);
  const containers = new Map<string, Tally & { components: Map<string, Tally> }>();
  const slot = (place: Place): { container: Tally & { components: Map<string, Tally> }; component: Tally } => {
    let container = containers.get(place.container);
    if (!container) containers.set(place.container, (container = { ...emptyTally(), components: new Map() }));
    let component = container.components.get(place.component);
    if (!component) container.components.set(place.component, (component = emptyTally()));
    return { container, component };
  };

  const fileOf = (n: GraphNode): string | undefined => (n.kind === 'file' ? n.name : n.loc?.file);
  const placeOfFile = new Map<string, Place>();
  const placeOf = (file: string): Place => {
    let p = placeOfFile.get(file);
    if (!p) placeOfFile.set(file, (p = locate(file)));
    return p;
  };

  for (const n of graph.nodes) {
    const file = fileOf(n);
    if (!file || isExcluded(file) || !['file', 'function', 'route', 'endpoint'].includes(n.kind)) continue;
    const { container, component } = slot(placeOf(file));
    bump(container, n);
    bump(component, n);
  }

  const findingsIn = countFindings(findings);

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const component = collectRelations();
  const container = collectRelations();
  const externals = new Map<string, External>();

  for (const e of graph.edges) {
    const from = nodeById.get(e.from);
    const to = nodeById.get(e.to);
    if (!from || !to) continue;
    const a = fileOf(from);
    const b = fileOf(to);
    if (!a || !b || isExcluded(a) || isExcluded(b)) continue;
    const pa = placeOf(a);
    const pb = placeOf(b);
    const same = pa.container === pb.container && pa.component === pb.component;

    if (e.kind === 'imports' && !same) {
      component.add('imports', componentId(pa.container, pa.component), componentId(pb.container, pb.component), b);
      if (pa.container !== pb.container) container.add('imports', containerId(pa.container), containerId(pb.container), b);
    } else if (e.kind === 'http-calls' && from.kind === 'endpoint' && to.kind === 'route' && !same) {
      // endpoint -> route; the endpoint's own file is the caller.
      const example = to.name;
      component.add('http', componentId(pa.container, pa.component), componentId(pb.container, pb.component), example);
      if (pa.container !== pb.container) container.add('http', containerId(pa.container), containerId(pb.container), example);
    } else if (e.kind === 'http-calls' && to.kind === 'endpoint' && to.meta?.external === true) {
      // code -> endpoint on another host: an external API
      const host = String(to.meta.host ?? 'external');
      const id = `external:external-api:${host}`;
      if (!externals.has(id)) externals.set(id, { id, name: host, kind: 'external-api', evidence: `${to.loc?.file ?? a}:${to.loc?.startLine ?? 1}` });
      container.add('http', containerId(pa.container), id, to.name);
    }
  }

  // Datastores and brokers: from the dependencies each container declares.
  for (const path of containers.keys()) {
    const dir = path === ROOT ? '' : `${path}/`;
    const npm = source.text(`${dir}package.json`);
    const deps = npm === undefined ? new Set<string>() : npmDependencies(npm);
    const pyFile = ['requirements.txt', 'pyproject.toml'].map((f) => `${dir}${f}`).find((f) => source.text(f) !== undefined);
    const py = pyFile ? (source.text(pyFile) ?? '') : '';
    for (const tech of TECH) {
      const viaNpm = tech.npm.some((p) => deps.has(p));
      const viaPy = tech.py.some((p) => mentionsPythonPackage(py, p));
      if (!viaNpm && !viaPy) continue;
      const id = `external:${tech.kind}:${tech.name}`;
      if (!externals.has(id)) externals.set(id, { id, name: tech.name, kind: tech.kind, evidence: `declared in ${viaNpm ? `${dir}package.json` : pyFile}` });
      container.add('uses', containerId(path), id);
    }
  }

  const containerRelations = container.finish();
  const list: Container[] = [...containers.entries()]
    .sort(([a], [b]) => byText(a, b))
    .map(([path, tally]) => {
      const id = containerId(path);
      const kind: ContainerKind = tally.routes > 0 ? 'backend' : tally.endpoints > 0 ? 'client' : 'library';
      const components: Component[] = [...tally.components.entries()]
        .sort(([a], [b]) => byText(a, b))
        .map(([cname, ct]) => ({
          id: componentId(path, cname),
          name: cname,
          path: cname === ROOT_COMPONENT ? path : `${path === ROOT ? '' : `${path}/`}${cname}`,
          files: ct.files,
          functions: ct.functions,
          findings: findingsIn.get(componentId(path, cname)) ?? 0,
        }));
      return {
        id,
        name: path === ROOT ? name : path,
        path,
        kind,
        languages: [...tally.languages].sort(),
        files: tally.files,
        functions: tally.functions,
        routes: tally.routes,
        endpoints: tally.endpoints,
        findings: findingsIn.get(id) ?? 0,
        components,
      };
    });

  return {
    name,
    containers: list,
    externals: [...externals.values()].sort((a, b) => byText(a.id, b.id)),
    relations: containerRelations,
    componentRelations: component.finish(),
  };
}
