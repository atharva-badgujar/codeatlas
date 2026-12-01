import fs from 'node:fs';
import path from 'node:path';
import { deriveArchitecture, type Architecture } from '@codeatlas/architecture';
import { fsSource, type ScanResult } from '@codeatlas/engine';

/** Writes a scan to `out` (the results folder, never the project). `project` is the folder that was analysed. Returns the architecture it derived. */
export function writeScan(out: string, root: string, result: ScanResult, project = root): Architecture {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'graph.json'), JSON.stringify(result.graph));
  fs.writeFileSync(path.join(out, 'findings.json'), JSON.stringify(result.findings, null, 2));
  fs.writeFileSync(
    path.join(out, 'meta.json'),
    JSON.stringify({ root, project, scannedAt: new Date().toISOString(), warnings: result.warnings, stats: result.stats }, null, 2),
  );
  // Datastores come from dependency files, which only the server side can read.
  const architecture = deriveArchitecture(result.graph, result.findings, fsSource(root), { name: path.basename(path.resolve(project)) });
  fs.writeFileSync(path.join(out, 'architecture.json'), JSON.stringify(architecture));
  // A stale review from an earlier run would otherwise show up in this scan's viewer.
  for (const stale of ['review.json', 'review.md']) fs.rmSync(path.join(out, stale), { force: true });
  return architecture;
}

export type TriageReason = 'false_positive' | 'wont_fix' | 'intentional';
export interface TriageEntry {
  state: 'dismissed';
  reason: TriageReason;
  note?: string;
  title?: string;
  at: string;
}
export const TRIAGE_REASONS: TriageReason[] = ['false_positive', 'wont_fix', 'intentional'];

/** Dismissed issues, keyed by stable finding id. Lives next to the scan results, so it survives rescans. */
export function readTriage(out: string): Record<string, TriageEntry> {
  try {
    return JSON.parse(fs.readFileSync(path.join(out, 'triage.json'), 'utf8')) as Record<string, TriageEntry>;
  } catch {
    return {};
  }
}

export function setTriage(out: string, id: string, entry: TriageEntry | null): Record<string, TriageEntry> {
  const all = readTriage(out);
  if (entry) all[id] = entry;
  else delete all[id];
  fs.mkdirSync(out, { recursive: true });
  const tmp = path.join(out, `triage.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
  fs.renameSync(tmp, path.join(out, 'triage.json')); // atomic: the viewer and the MCP server may both write
  return all;
}
