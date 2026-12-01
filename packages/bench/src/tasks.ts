import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isTestPath, type GraphNode } from '@codeatlas/core';
import { makeCtx, type Ctx } from '@codeatlas/context';
import { fsSource, scanRepo } from '@codeatlas/engine';
import { reviewRepo } from '@codeatlas/review';
import { mineHistory } from '@codeatlas/history';

/** One localization question with its answer key, against the code as it was when the question was asked. */
export interface Task {
  id: string;
  task: string;
  ctx: Ctx;
  /** Node ids (in `ctx`) of the code a correct answer must point at. */
  gold: Set<string>;
  /** Test files that belong with the change, when known. */
  goldTests: Set<string>;
  /** Every non-test file the change touched, when known (for file-level impact). */
  goldFiles: Set<string>;
}

interface TaskFile {
  task: string;
  gold: string[];
  tests?: string[];
}

/** `path/to/file.ts:name` -> node ids. Several nodes can share a name in one file (overloads, nested); all count. */
function goldIds(ctx: Ctx, refs: string[]): Set<string> {
  const out = new Set<string>();
  for (const ref of refs) {
    // The file part ends at its extension: names can contain colons (`DELETE /api/orders/:id handler`).
    const m = /^(.+?\.[A-Za-z]+):(.+)$/.exec(ref);
    if (!m) throw new Error(`gold "${ref}" should look like path/to/file.ts:name`);
    const [, file, name] = m;
    const hits = ctx.index.graph.nodes.filter((n) => n.loc?.file === file && n.name === name && n.kind !== 'file');
    if (hits.length === 0) throw new Error(`gold "${ref}" is not in the scan`);
    for (const h of hits) out.add(h.id);
  }
  return out;
}

/** Hand-written tasks from `<fixture>/TASKS.json`. */
export function fixtureTasks(dir: string): Task[] {
  const file = path.join(dir, 'TASKS.json');
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskFile[];
  const ctx = makeCtx(scanRepo(dir).graph, fsSource(dir));
  return list.map((t, i) => {
    const gold = goldIds(ctx, t.gold);
    return { id: `${path.basename(dir)}#${i + 1}`, task: t.task, ctx, gold, goldTests: new Set(t.tests ?? []), goldFiles: new Set([...gold].map((id) => ctx.index.byId.get(id)!.loc!.file)) };
  });
}

export interface CommitOptions {
  /** How many usable commits to turn into tasks. Default 20. */
  limit?: number;
  /** Skip commits that change more functions than this: they are refactors, not tasks. Default 15. */
  maxFunctions?: number;
  /** Where the exported snapshots go (outside the repository). */
  workDir: string;
}

const SKIP_MESSAGE = /\b(bump|release|version|format|prettier|lint|typo|merge|chore\(deps\)|dependabot|renovate)\b/i;

/**
 * Tasks mined from a repository's history, the way SWE-bench-style localization sets are built: the commit message is
 * the task and the functions the commit modified are the answer. Every question is asked against the parent commit,
 * so the answer cannot leak from the code that solved it.
 */
export function commitTasks(repo: string, options: CommitOptions): { tasks: Task[]; skipped: number } {
  const limit = options.limit ?? 20;
  const maxFns = options.maxFunctions ?? 15;
  const log = execFileSync('git', ['-C', repo, 'log', '--no-merges', '--format=%H%x00%P%x00%s', '-n', String(limit * 15)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const tasks: Task[] = [];
  let skipped = 0;
  for (const line of log.split('\n').filter(Boolean)) {
    if (tasks.length >= limit) break;
    const [sha, parents, subject] = line.split('\0');
    const parent = parents.split(' ')[0];
    if (!parent || SKIP_MESSAGE.test(subject) || subject.trim().split(/\s+/).length < 3) { skipped += 1; continue; }
    let r: ReturnType<typeof reviewRepo>;
    try {
      r = reviewRepo({ dir: repo, base: parent, head: sha, outDir: options.workDir });
    } catch {
      skipped += 1;
      continue;
    }
    const modified = r.review.functions.modified.filter((f) => !isTestPath(f.file));
    if (modified.length === 0 || modified.length > maxFns) { skipped += 1; continue; }
    // History up to the parent only: what was knowable when the task was asked.
    let history;
    try { history = mineHistory(repo, { until: parent }); } catch { history = undefined; }
    const ctx = makeCtx(r.baseScan.graph, fsSource(r.baseRoot), { history });
    // Modified functions are named by their head location; find the same function in the base graph.
    const byKey = new Map<string, GraphNode>();
    for (const n of ctx.index.graph.nodes) if (n.kind === 'function' && n.loc) byKey.set(`${n.loc.file}|${n.name}`, n);
    const gold = new Set(modified.map((f) => byKey.get(`${f.file}|${f.name}`)?.id).filter((x): x is string => Boolean(x)));
    if (gold.size === 0) { skipped += 1; continue; }
    const baseFiles = new Set(ctx.index.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name));
    const goldTests = new Set(r.review.files.map((f) => f.file).filter((f) => isTestPath(f) && baseFiles.has(f)));
    const goldFiles = new Set(r.review.files.map((f) => f.file).filter((f) => !isTestPath(f) && baseFiles.has(f)));
    tasks.push({ id: sha.slice(0, 8), task: subject, ctx, gold, goldTests, goldFiles });
  }
  return { tasks, skipped };
}

