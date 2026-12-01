import type { Architecture, Change, Component, Container, External, Relation } from './model';

const relKey = (r: Relation): string => `${r.kind}|${r.from}|${r.to}`;

function diffRelations(base: Relation[], head: Relation[]): Relation[] {
  const before = new Map(base.map((r) => [relKey(r), r]));
  const seen = new Set<string>();
  const out: Relation[] = [];
  for (const r of head) {
    const was = before.get(relKey(r));
    seen.add(relKey(r));
    const change: Change | undefined = !was ? 'added' : was.count !== r.count ? 'modified' : undefined;
    out.push(change ? { ...r, change } : r);
  }
  for (const r of base) if (!seen.has(relKey(r))) out.push({ ...r, change: 'removed' });
  return out.sort((a, b) => (relKey(a) < relKey(b) ? -1 : 1));
}

const sameCounts = (a: Component | Container, b: Component | Container): boolean => a.files === b.files && a.functions === b.functions;

function diffComponents(base: Component[], head: Component[]): Component[] {
  const before = new Map(base.map((c) => [c.id, c]));
  const out: Component[] = head.map((c) => {
    const was = before.get(c.id);
    if (!was) return { ...c, change: 'added' as const };
    return sameCounts(was, c) ? c : { ...c, change: 'modified' as const };
  });
  const keep = new Set(head.map((c) => c.id));
  for (const c of base) if (!keep.has(c.id)) out.push({ ...c, change: 'removed' });
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * The head architecture with every difference from `base` marked: `added`, `modified` (counts differ, a component or a
 * route changed) or `removed`. Removed elements are kept in the result so a diagram can draw what is gone.
 */
export function diffArchitecture(base: Architecture, head: Architecture): Architecture {
  const before = new Map(base.containers.map((c) => [c.id, c]));
  const containers: Container[] = head.containers.map((c) => {
    const was = before.get(c.id);
    if (!was) return { ...c, components: c.components.map((k) => ({ ...k, change: 'added' as const })), change: 'added' as const };
    const components = diffComponents(was.components, c.components);
    const touched = components.some((k) => k.change) || !sameCounts(was, c) || was.routes !== c.routes || was.endpoints !== c.endpoints;
    return { ...c, components, ...(touched ? { change: 'modified' as const } : {}) };
  });
  const kept = new Set(head.containers.map((c) => c.id));
  for (const c of base.containers) {
    if (!kept.has(c.id)) containers.push({ ...c, components: c.components.map((k) => ({ ...k, change: 'removed' as const })), change: 'removed' });
  }
  containers.sort((a, b) => (a.id < b.id ? -1 : 1));

  const beforeX = new Map(base.externals.map((x) => [x.id, x]));
  const externals: External[] = head.externals.map((x) => (beforeX.has(x.id) ? x : { ...x, change: 'added' as const }));
  const keptX = new Set(head.externals.map((x) => x.id));
  for (const x of base.externals) if (!keptX.has(x.id)) externals.push({ ...x, change: 'removed' });
  externals.sort((a, b) => (a.id < b.id ? -1 : 1));

  return {
    ...head,
    containers,
    externals,
    relations: diffRelations(base.relations, head.relations),
    componentRelations: diffRelations(base.componentRelations, head.componentRelations),
  };
}

/** Counts for a one-line summary: how many elements were added, removed or changed. */
export function changeSummary(arch: Architecture): Record<Change, number> {
  const count: Record<Change, number> = { added: 0, removed: 0, modified: 0 };
  const tally = (c?: Change): void => { if (c) count[c] += 1; };
  for (const c of arch.containers) { tally(c.change); for (const k of c.components) tally(k.change); }
  for (const x of arch.externals) tally(x.change);
  for (const r of arch.relations) tally(r.change);
  return count;
}
