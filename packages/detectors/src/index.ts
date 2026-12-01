import crypto from 'node:crypto';
import {
  fileId,
  isLegacyPath,
  isTestPath,
  stronglyConnected,
  type Source,
  type Certainty,
  type Finding,
  type FindingKind,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Loc,
} from '@codeatlas/core';
import { detectAuthIssues } from './auth';
import { findingId, JS_TOKEN, PY_TOKEN, sourceTexts } from './shared';

export { detectAuthIssues };

const MIN_CLONE_TOKENS = 40;
const KIND_ORDER: FindingKind[] = ['import-cycle', 'duplicate-code', 'unused-function', 'unmatched-endpoint', 'auth-issue'];
const CERTAINTY_ORDER: Certainty[] = ['certain', 'likely', 'possible'];

const shortName = (id: string): string => id.replace(/^file:/, '');

const components = (graph: Graph, edges: GraphEdge[]): string[][] => {
  const succ = new Map<string, string[]>();
  for (const e of edges) succ.set(e.from, [...(succ.get(e.from) ?? []), e.to]);
  const files = graph.nodes.filter((n) => n.kind === 'file').map((n) => n.id);
  return stronglyConnected(files, (id) => succ.get(id) ?? []).filter((c) => c.length >= 2);
};

/**
 * Import loops. Imports inside a function body (label `lazy`) are the standard way to break a loop
 * at load time, so they are left out of the main check. A loop that exists only through lazy
 * imports is reported separately as `possible`.
 */
export function detectImportCycles(graph: Graph): Finding[] {
  const importEdges = graph.edges.filter((e) => e.kind === 'imports');
  const loadTime = importEdges.filter((e) => !e.label); // used while the file loads
  const atRest = importEdges.filter((e) => e.label !== 'lazy'); // plus imports used only inside functions
  const loadComps = components(graph, loadTime);
  const loadKeys = new Set(loadComps.map((c) => c.join('|')));
  const restComps = components(graph, atRest).filter((c) => !loadKeys.has(c.join('|')));
  const restKeys = new Set(restComps.map((c) => c.join('|')));
  const lazyOnly = components(graph, importEdges).filter((c) => !loadKeys.has(c.join('|')) && !restKeys.has(c.join('|')));

  const describe = (comp: string[], edges: GraphEdge[]) => {
    const members = new Set(comp);
    const inside = edges.filter((e) => members.has(e.from) && members.has(e.to));
    const names = comp.map(shortName);
    return {
      inside,
      names: `${names.slice(0, 4).join(' ↔ ')}${names.length > 4 ? ` (+${names.length - 4})` : ''}`,
      evidence: inside.map((e) => e.evidence).filter((l): l is Loc => Boolean(l)).slice(0, 12),
    };
  };

  const findings: Finding[] = [];
  for (const comp of loadComps) {
    const { inside, names, evidence } = describe(comp, loadTime);
    findings.push({
      id: findingId('import-cycle', comp),
      kind: 'import-cycle',
      certainty: inside.every((e) => e.confidence === 'exact') ? 'certain' : 'likely',
      title: `Circular import: ${names}`,
      detail:
        `${comp.length} files import each other in a loop, and something imported across it is used while the files load, ` +
        `so the result can depend on which file is loaded first. Found by following import edges (${inside.length} inside the loop).`,
      evidence,
      nodeIds: comp,
    });
  }
  for (const comp of restComps) {
    const { inside, names, evidence } = describe(comp, atRest);
    findings.push({
      id: findingId('import-cycle', ['deferred', ...comp]),
      kind: 'import-cycle',
      certainty: 'likely',
      title: `Circular import that works today: ${names}`,
      detail:
        `${comp.length} files import each other, but every imported name is only used inside a function, so nothing is needed ` +
        `while the files load and the loop works at runtime (${inside.length} imports in the loop). It is still fragile: ` +
        'one top-level use added later (a constant, a class base, a call) would break it. A small shared module that both sides import removes the loop.',
      evidence,
      nodeIds: comp,
    });
  }
  for (const comp of lazyOnly) {
    const { names, evidence } = describe(comp, importEdges);
    findings.push({
      id: findingId('import-cycle', ['lazy', ...comp]),
      kind: 'import-cycle',
      certainty: 'possible',
      title: `Import loop broken by a lazy import: ${names}`,
      detail:
        'These files form a loop only through an import inside a function (or a dynamic import). That is the usual deliberate way ' +
        'to avoid a load-time cycle, so it is probably fine, but the files are still tightly coupled.',
      evidence,
      nodeIds: comp,
    });
  }
  return findings;
}

/** Words in all scanned files, used to check whether an "unused" name appears anywhere else. */
function wordCounts(graph: Graph, source: Source): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of graph.nodes) {
    if (n.kind !== 'file') continue;
    const text = source.text(n.name);
    if (text === undefined) continue;
    for (const w of text.match(/[A-Za-z_$][\w$]*/g) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return counts;
}

export function detectUnusedFunctions(graph: Graph, source: Source): Finding[] {
  const incoming = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) {
    if (e.kind === 'calls' || e.kind === 'references' || e.kind === 'handles') {
      incoming.set(e.to, [...(incoming.get(e.to) ?? []), e]);
    }
  }
  const counts = wordCounts(graph, source);
  const findings: Finding[] = [];

  for (const n of graph.nodes) {
    if (n.kind !== 'function' || !n.loc) continue;
    if (n.meta?.anonymous || n.meta?.method) continue; // methods are dispatched dynamically: not provable
    if (isTestPath(n.loc.file)) continue;
    if (Array.isArray(n.meta?.decorators) && n.meta.decorators.length > 0) continue; // registered by a decorator
    if (/^(main|__init__|setup|teardown)$/.test(n.name) || n.name.startsWith('test_')) continue;

    // A reference from the function's own file at top level (module.exports = { f }) marks an
    // export; it is not a use.
    const ownFile = fileId(n.loc.file);
    const uses = (incoming.get(n.id) ?? []).filter((e) => !(e.from === ownFile && e.kind === 'references'));
    if (uses.length > 0) continue;

    const exported = n.meta?.exported === true && n.language !== 'py';
    const elsewhere = (counts.get(n.name) ?? 1) - 1;
    let certainty: Certainty = exported ? 'possible' : 'likely';
    const reasons = [
      exported
        ? 'It is exported, but nothing in the scanned code calls or references it (it may be used by code outside this repo).'
        : 'Nothing in the scanned code calls or references it, and it is not exported.',
    ];
    if (elsewhere > 0) {
      certainty = 'possible';
      reasons.push(
        `The name also appears ${elsewhere} more time(s) in the code (a string, a dynamic call, or a call the analyzer could not resolve).`,
      );
    }
    const legacy = isLegacyPath(n.loc.file);
    if (legacy) reasons.push('It sits in a folder whose name says it was retired, so it is most likely clean-up work: delete the folder once you are sure.');
    findings.push({
      id: findingId('unused-function', [n.id]),
      kind: 'unused-function',
      certainty,
      title: `Possibly unused: ${n.name}`,
      detail: reasons.join(' '),
      evidence: [n.loc],
      nodeIds: [n.id],
      ...(legacy ? { tags: ['legacy'] } : {}),
    });
  }
  return findings;
}

const JS_KEYWORDS = new Set(
  'function return if else for while do const let var new await async class extends try catch finally throw switch case break continue in of typeof instanceof import export default from this null undefined true false void delete yield static'.split(' '),
);
const PY_KEYWORDS = new Set(
  'def return if elif else for while in not and or is try except finally raise with as import from class lambda yield await async pass None True False self cls global nonlocal assert del break continue'.split(' '),
);
/** Normalised token stream: comments dropped, identifiers -> ID, literals -> STR / NUM. */
export function normalizedTokens(source: string, lang: 'py' | 'js'): string[] {
  const keywords = lang === 'py' ? PY_KEYWORDS : JS_KEYWORDS;
  const out: string[] = [];
  for (const t of source.match(lang === 'py' ? PY_TOKEN : JS_TOKEN) ?? []) {
    if (t.startsWith('//') || t.startsWith('/*') || (lang === 'py' && t.startsWith('#'))) continue;
    if (/^["'`]/.test(t) || t.startsWith('"""') || t.startsWith("'''")) out.push('STR');
    else if (/^\d/.test(t)) out.push('NUM');
    else if (/^[A-Za-z_$]/.test(t)) out.push(keywords.has(t) ? t : 'ID');
    else out.push(t);
  }
  return out;
}

/** The app a file belongs to: the nearest folder that has its own package.json / pyproject, else the top-level folder. */
const appOf = (file: string): string => file.split('/')[0] + (file.includes('/') ? '/' : '');

const contains = (a: Loc, b: Loc): boolean => a.file === b.file && a.startLine <= b.startLine && a.endLine >= b.endLine;

/** Type-1/2 clones: functions with identical token streams after renaming identifiers and literals. */
export function detectDuplicates(graph: Graph, source: Source): Finding[] {
  // Unreadable means no text, and no text means no clone.
  const texts = sourceTexts(source);

  const groups = new Map<string, Array<{ node: GraphNode; raw: string; tokens: number }>>();
  for (const n of graph.nodes) {
    if (n.kind !== 'function' || !n.loc || isTestPath(n.loc.file)) continue;
    const text = texts.functionText(n);
    const tokens = normalizedTokens(text, n.language === 'py' ? 'py' : 'js');
    if (tokens.length < MIN_CLONE_TOKENS) continue;
    const hash = crypto.createHash('sha1').update(tokens.join(' ')).digest('hex');
    const raw = crypto.createHash('sha1').update(text.replace(/\s+/g, ' ').trim()).digest('hex');
    groups.set(hash, [...(groups.get(hash) ?? []), { node: n, raw, tokens: tokens.length }]);
  }

  const findings: Finding[] = [];
  for (const members of groups.values()) {
    // Drop members nested inside another member (an outer function contains its inner copy).
    const kept = members.filter(
      (m) => !members.some((o) => o !== m && o.node.loc && m.node.loc && contains(o.node.loc, m.node.loc) && !contains(m.node.loc, o.node.loc)),
    );
    if (kept.length < 2) continue;
    const ids = kept.map((m) => m.node.id).sort();
    const identical = kept.every((m) => m.raw === kept[0].raw);
    const legacyCopies = kept.filter((m) => isLegacyPath(m.node.loc!.file)).length;
    const apps = new Set(kept.map((m) => appOf(m.node.loc!.file)));
    const tags = [...(legacyCopies > 0 ? ['legacy'] : []), ...(apps.size > 1 && legacyCopies === 0 ? ['cross-app'] : [])];
    findings.push({
      id: findingId('duplicate-code', ids),
      kind: 'duplicate-code',
      certainty: identical ? 'certain' : 'likely',
      title: `Duplicate code: ${kept.map((m) => m.node.name).sort().slice(0, 4).join(', ')}${kept.length > 4 ? ` (+${kept.length - 4})` : ''}`,
      detail:
        `${kept.length} functions have the same structure (${kept[0].tokens} tokens)` +
        (identical ? ' and identical text.' : ' once variable names and literal values are ignored.') +
        (legacyCopies > 0
          ? ` ${legacyCopies === kept.length ? 'All copies sit' : 'At least one copy sits'} in a retired-looking folder, so this is mostly leftover code.`
          : apps.size > 1
            ? ` The copies live in separate apps (${[...apps].sort().join(', ')}); that is often deliberate when the apps ship separately.`
            : ' Consider keeping one and reusing it.'),
      evidence: [...new Map(kept.map((m) => [`${m.node.loc!.file}:${m.node.loc!.startLine}-${m.node.loc!.endLine}`, m.node.loc!])).values()].sort((a, b) =>
        a.file + String(a.startLine).padStart(8, '0') < b.file + String(b.startLine).padStart(8, '0') ? -1 : 1,
      ),
      nodeIds: ids,
      ...(tags.length > 0 ? { tags } : {}),
    });
  }
  return findings;
}

export function detectUnmatchedEndpoints(graph: Graph): Finding[] {
  const linked = new Set(graph.edges.filter((e) => e.kind === 'http-calls').map((e) => e.from));
  const findings: Finding[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== 'endpoint' || linked.has(n.id)) continue;
    if (n.meta?.external) continue; // another host's API: there is no route of ours to find
    if (n.loc && isTestPath(n.loc.file)) continue; // a test calling the API; the useful signal is the missing route, not the test
    findings.push({
      id: findingId('unmatched-endpoint', [n.id]),
      kind: 'unmatched-endpoint',
      certainty: 'possible',
      title: `No server route found for ${n.name}`,
      detail:
        'The client calls this URL, but no route in the scanned code serves it. It may be an external API, ' +
        'a route registered dynamically, or a mount prefix the analyzer could not resolve.',
      evidence: n.loc ? [n.loc] : [],
      nodeIds: [n.id],
    });
  }
  return findings;
}

/** Runs every detector. `source` supplies the code text that the graph itself does not carry. */
export function runDetectors(graph: Graph, source: Source): Finding[] {
  const all = [
    ...detectImportCycles(graph),
    ...detectDuplicates(graph, source),
    ...detectUnusedFunctions(graph, source),
    ...detectUnmatchedEndpoints(graph),
    ...detectAuthIssues(graph, source),
  ];
  const sorted = all.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      CERTAINTY_ORDER.indexOf(a.certainty) - CERTAINTY_ORDER.indexOf(b.certainty) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
      (a.evidence[0]?.startLine ?? 0) - (b.evidence[0]?.startLine ?? 0),
  );
  // Two same-named functions in one file share a stable id; keep ids unique within a scan.
  const seen = new Map<string, number>();
  for (const f of sorted) {
    const n = (seen.get(f.id) ?? 0) + 1;
    seen.set(f.id, n);
    if (n > 1) f.id = `${f.id}-${n}`;
  }
  return sorted;
}
