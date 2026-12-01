import { deriveArchitecture } from '@codeatlas/architecture';
import { indexGraph, memorySource } from '@codeatlas/core';
import { apiJson, apiReviewMarkdown, snapshot } from './api.js';
import { buildSearchIndex } from './logic.js';

const push = (map, key, value) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** Loads the scan and builds the indexes every view uses. */
export async function loadData() {
  const [graph, findings, meta] = await Promise.all([apiJson('graph'), apiJson('findings'), apiJson('meta')]);
  const data = buildData(graph, findings, meta);
  const optional = (name, fallback) => apiJson(name).then((v) => v ?? fallback).catch(() => fallback);
  // The server also reads dependency files (for datastores); without it the browser derives what it can from the graph.
  data.architecture = (await optional('architecture', null)) ?? data.architecture;
  data.triage = await optional('triage', {});
  data.env = await optional('env', null);
  data.insights = await optional('insights', null);
  // A review is optional: it exists only when the output directory came from `codeatlas review`.
  const review = await optional('review', null);
  if (review) {
    data.review = review;
    data.reviewMarkdown = await apiReviewMarkdown().catch(() => '');
  }
  data.shared = snapshot()?.shared ?? null;
  return data;
}

/** Builds the lookup tables the views use. Pure, so it can be tested without a server. */
export function buildData(graph, findings, meta) {
  const index = indexGraph(graph);
  const { byId, out, inn } = index;

  const fileOf = (n) => (n.kind === 'file' ? n.name : n.loc?.file);
  const findingsByFile = new Map();
  const cycleFiles = new Set();
  const findingsByNode = new Map();
  for (const f of findings) {
    const files = new Set(f.evidence.map((l) => l.file));
    for (const id of f.nodeIds) {
      push(findingsByNode, id, f);
      const n = byId.get(id);
      const file = n && fileOf(n);
      if (file) files.add(file);
      if (f.kind === 'import-cycle') cycleFiles.add(id);
    }
    for (const file of files) findingsByFile.set(file, (findingsByFile.get(file) ?? 0) + 1);
  }

  // Files that sit in a proven or likely load-time import cycle, numbered by cycle.
  const cycleOf = new Map();
  findings
    .filter((f) => f.kind === 'import-cycle' && f.certainty !== 'possible')
    .forEach((f, i) => f.nodeIds.forEach((id) => cycleOf.set(id, i)));

  const functionsByFile = new Map();
  for (const n of graph.nodes) if (n.kind === 'function' && n.loc) functionsByFile.set(n.loc.file, (functionsByFile.get(n.loc.file) ?? 0) + 1);

  const data = { graph, findings, meta, index, byId, out, inn, findingsByFile, findingsByNode, cycleFiles, cycleOf, functionsByFile };
  data.searchIndex = buildSearchIndex(data);
  data.architecture = deriveArchitecture(graph, findings, memorySource({}), { name: baseName(String(meta.project ?? meta.root ?? 'project')) });
  return data;
}

export const baseName = (p) => p.split('/').pop();

export function label(n) {
  if (n.kind === 'file') return baseName(n.name);
  return n.name.length > 38 ? `${n.name.slice(0, 36)}…` : n.name;
}
