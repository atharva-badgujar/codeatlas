import type { Architecture, Change, Diagram, DiagramEdge, DiagramNode, Relation } from './model';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "GET /a, POST /b +2": the edge text for a relation. */
export function relationLabel(r: Pick<Relation, 'kind' | 'count' | 'examples'>): string | undefined {
  if (r.kind === 'uses') return undefined;
  if (r.kind === 'imports') return plural(r.count, 'import');
  const shown = r.examples.slice(0, 2).join(', ');
  const more = r.count - Math.min(2, r.examples.length);
  return more > 0 ? `${shown} +${more}` : shown;
}

const externalSubtitle = { datastore: 'datastore', broker: 'message broker', 'external-api': 'external API' } as const;

/** The containers of a project, the datastores and external APIs they use, and how they depend on each other. */
export function containersDiagram(arch: Architecture): Diagram {
  const nodes: DiagramNode[] = [
    ...arch.containers.map((c): DiagramNode => ({
      id: c.id,
      title: c.name,
      subtitle: [c.kind, c.languages.join(' / '), plural(c.files, 'file')].filter(Boolean).join(' · '),
      kind: 'container',
      ...(c.findings > 0 ? { badge: plural(c.findings, 'finding') } : {}),
      ...(c.change ? { change: c.change } : {}),
    })),
    ...arch.externals.map((x): DiagramNode => ({ id: x.id, title: x.name, subtitle: externalSubtitle[x.kind], kind: x.kind, ...(x.change ? { change: x.change } : {}) })),
  ];
  const edges: DiagramEdge[] = arch.relations.map((r) => ({
    from: r.from,
    to: r.to,
    label: relationLabel(r),
    style: r.kind === 'imports' ? 'dashed' : 'solid',
    ...(r.cycle ? { warn: true } : {}),
    ...(r.change ? { change: r.change } : {}),
  }));
  return { type: 'graph', title: `${arch.name}: containers`, nodes, edges };
}

/**
 * The components of one container. Anything outside it that the container's components depend on, or that depends on
 * them, appears as a single "outside" node standing for that whole container.
 */
export function componentsDiagram(arch: Architecture, containerId: string): Diagram | undefined {
  const container = arch.containers.find((c) => c.id === containerId);
  if (!container) return undefined;
  const ownerOf = new Map<string, string>();
  for (const c of arch.containers) for (const comp of c.components) ownerOf.set(comp.id, c.id);
  const inside = new Set(container.components.map((c) => c.id));

  const outsideNodes = new Map<string, DiagramNode>();
  const merged = new Map<string, { from: string; to: string; kind: Relation['kind']; count: number; examples: Set<string>; cycle: boolean; change?: Change }>();
  const place = (id: string): string | undefined => {
    if (inside.has(id)) return id;
    const owner = ownerOf.get(id);
    if (!owner || owner === containerId) return undefined;
    if (!outsideNodes.has(owner)) {
      const other = arch.containers.find((c) => c.id === owner)!;
      outsideNodes.set(owner, { id: owner, title: other.name, subtitle: `outside · ${other.kind}`, kind: 'outside' });
    }
    return owner;
  };

  for (const r of arch.componentRelations) {
    if (!inside.has(r.from) && !inside.has(r.to)) continue;
    const from = place(r.from);
    const to = place(r.to);
    if (!from || !to || from === to) continue;
    const key = `${r.kind}|${from}|${to}`;
    const acc = merged.get(key) ?? { from, to, kind: r.kind, count: 0, examples: new Set<string>(), cycle: false };
    acc.count += r.count;
    for (const e of r.examples) acc.examples.add(e);
    acc.cycle = acc.cycle || r.cycle;
    if (r.change) acc.change = acc.change && acc.change !== r.change ? 'modified' : r.change;
    merged.set(key, acc);
  }

  const nodes: DiagramNode[] = [
    ...container.components.map((c): DiagramNode => ({
      id: c.id,
      title: c.name === '(root)' ? '(top level)' : c.name,
      subtitle: `${plural(c.files, 'file')} · ${plural(c.functions, 'function')}`,
      kind: 'component',
      ...(c.findings > 0 ? { badge: plural(c.findings, 'finding') } : {}),
      ...(c.change ? { change: c.change } : {}),
    })),
    ...outsideNodes.values(),
  ];
  const edges: DiagramEdge[] = [...merged.values()]
    .sort((a, b) => (`${a.kind}|${a.from}|${a.to}` < `${b.kind}|${b.from}|${b.to}` ? -1 : 1))
    .map((m) => ({
      from: m.from,
      to: m.to,
      label: relationLabel({ kind: m.kind, count: m.count, examples: [...m.examples].sort() }),
      style: m.kind === 'imports' ? 'dashed' : 'solid',
      ...(m.cycle ? { warn: true } : {}),
      ...(m.change ? { change: m.change } : {}),
    }));
  return { type: 'graph', title: `${sentence(container.name)}: components`, nodes, edges };
}
