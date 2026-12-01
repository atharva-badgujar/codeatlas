import fs from 'node:fs';
import path from 'node:path';
import { deriveArchitecture, diffArchitecture, type Architecture } from '@codeatlas/architecture';
import { fsSource, scanRepo, type ScanResult } from '@codeatlas/engine';
import { buildReview, type Review } from './diff';
import { changedLines, exportCommit, exportWorktree, resolveCommit, WORKTREE } from './git';
import { renderMarkdown } from './markdown';

export { buildReview, stableId } from './diff';
export type { Review, ReviewComment, Impact } from './diff';
export { renderMarkdown } from './markdown';
export { WORKTREE, suggestRange } from './git';
export type { Range } from './git';

export interface ReviewOptions {
  /** Directory inside a git repository; the scan covers this directory's subtree. */
  dir: string;
  base: string;
  /** A ref, or `WORKTREE` for the current (possibly uncommitted) state. Default `HEAD`. */
  head?: string;
  outDir: string;
}

export interface ReviewResult {
  review: Review;
  markdown: string;
  headScan: ScanResult;
  baseScan: ScanResult;
  /** Directory holding the exported base sources. */
  baseRoot: string;
  /** Directory holding the exported head sources (what the viewer's source panel reads). */
  headRoot: string;
  runDir: string;
}

/**
 * Compares two states of a repo structurally. Read-only on the repo (git archive / diff / ls-files).
 * Exports both states into a fresh run directory below `outDir`; nothing is deleted afterwards.
 */
export function reviewRepo(options: ReviewOptions): ReviewResult {
  const dir = path.resolve(options.dir);
  const outDir = path.resolve(options.outDir);
  if (outDir === dir || outDir.startsWith(dir + path.sep)) {
    throw new Error(`refusing to write review output inside the reviewed directory: ${outDir}`);
  }

  const headRef = options.head ?? 'HEAD';
  const baseSha = resolveCommit(dir, options.base);
  const headSha = headRef === WORKTREE ? null : resolveCommit(dir, headRef);

  fs.mkdirSync(outDir, { recursive: true });
  const runDir = fs.mkdtempSync(path.join(outDir, 'run-'));
  const baseRoot = path.join(runDir, 'base');
  const headRoot = path.join(runDir, 'head');

  exportCommit(dir, baseSha, baseRoot);
  if (headSha) exportCommit(dir, headSha, headRoot);
  else exportWorktree(dir, headRoot);

  const changes = changedLines(dir, baseSha, headSha ?? WORKTREE);
  const baseScan = scanRepo(baseRoot);
  const headScan = scanRepo(headRoot);

  const review = buildReview({
    base: baseScan,
    head: headScan,
    changes,
    baseRef: options.base,
    headRef,
    baseSha,
    headSha,
    headSource: fsSource(headRoot),
  });
  const name = path.basename(dir);
  review.architecture = diffArchitecture(
    deriveArchitecture(baseScan.graph, baseScan.findings, fsSource(baseRoot), { name }),
    deriveArchitecture(headScan.graph, headScan.findings, fsSource(headRoot), { name }),
  );
  return { review, markdown: renderMarkdown(review), headScan, baseScan, baseRoot, headRoot, runDir };
}
