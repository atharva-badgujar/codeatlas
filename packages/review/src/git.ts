import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Read-only git helpers. Nothing here writes to the repository or its .git directory:
 * only `rev-parse`, `archive`, `diff` and `ls-files` are used.
 */
const run = (cwd: string, args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export const WORKTREE = 'WORKTREE';

export function resolveCommit(dir: string, ref: string): string {
  try {
    return run(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
  } catch {
    throw new Error(`unknown git ref "${ref}" in ${dir}`);
  }
}

/** Extracts the tree of commit `sha`, limited to `dir`'s subtree, into `dest`. */
export function exportCommit(dir: string, sha: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  // `sha` and `dest` are passed as positional parameters ($0, $1), never interpolated into the script.
  execFileSync('sh', ['-c', 'git archive "$0" -- . | tar -x -C "$1"', sha, dest], {
    cwd: dir,
    stdio: ['ignore', 'ignore', 'pipe'],
    maxBuffer: 1024 * 1024 * 1024,
  });
}

/**
 * Copies the working tree (tracked + untracked, honouring .gitignore) into `dest`, so that an
 * uncommitted state is scanned the same way as a commit: without node_modules or build output.
 */
export function exportWorktree(dir: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const files = run(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  for (const rel of files) {
    const from = path.join(dir, rel);
    try {
      if (!fs.statSync(from).isFile()) continue;
    } catch {
      continue; // listed but deleted in the working tree
    }
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

export interface Changes {
  /** Changed line ranges on the head side, per file (1-based, inclusive). */
  lines: Map<string, Array<[number, number]>>;
  added: Set<string>;
  deleted: Set<string>;
}

/** Which files and lines differ between `baseSha` and `head` (a ref or WORKTREE). */
export function changedLines(dir: string, baseSha: string, head: string): Changes {
  const args = ['diff', '--unified=0', '--no-color', '--no-renames', '--relative', baseSha];
  if (head !== WORKTREE) args.push(head);
  args.push('--', '.');
  const out = run(dir, args);

  const result: Changes = { lines: new Map(), added: new Set(), deleted: new Set() };
  let oldFile: string | null = null;
  let file: string | null = null;
  let isNew = false;
  const clean = (p: string): string => p.replace(/\t.*$/, '');

  for (const line of out.split('\n')) {
    if (line.startsWith('--- ')) {
      isNew = line.startsWith('--- /dev/null');
      oldFile = line.startsWith('--- a/') ? clean(line.slice(6)) : null;
    } else if (line.startsWith('+++ ')) {
      if (line.startsWith('+++ /dev/null')) {
        if (oldFile) result.deleted.add(oldFile);
        file = null;
      } else {
        file = clean(line.slice(6));
        if (isNew) result.added.add(file);
      }
    } else if (file) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const len = m[2] === undefined ? 1 : Number(m[2]);
      if (len > 0) result.lines.set(file, [...(result.lines.get(file) ?? []), [start, start + len - 1]]);
    }
  }

  if (head === WORKTREE) {
    // New untracked files are not in `git diff`; every line of them is new.
    for (const rel of run(dir, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean)) {
      result.added.add(rel);
      result.lines.set(rel, [[1, Number.MAX_SAFE_INTEGER]]);
    }
  }
  return result;
}

export interface Range {
  base: string;
  head: string;
  /** Plain-words description of what is being compared, shown to the user. */
  description: string;
}

const tryRun = (cwd: string, args: string[]): string | null => {
  try {
    return run(cwd, args).trim();
  } catch {
    return null;
  }
};

/**
 * Picks what to review when the user gave nothing:
 *  1. uncommitted changes under `dir`  -> HEAD vs the working tree
 *  2. a branch with its own commits    -> merge-base with main/master vs HEAD
 *  3. otherwise (on main, clean)       -> the last commit
 * Read-only (`status`, `rev-parse`, `merge-base`).
 */
export function suggestRange(dir: string): Range {
  if (tryRun(dir, ['rev-parse', '--git-dir']) === null) throw new Error(`${dir} is not inside a git repository`);
  if (tryRun(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) === null) {
    throw new Error('this repository has no commits yet, so there is nothing to compare');
  }
  const dirty = tryRun(dir, ['status', '--porcelain', '--', '.']);
  if (dirty) return { base: 'HEAD', head: WORKTREE, description: 'your uncommitted changes (working tree vs the last commit)' };

  const headSha = tryRun(dir, ['rev-parse', 'HEAD'])!;
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    const sha = tryRun(dir, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
    if (!sha) continue;
    const mergeBase = tryRun(dir, ['merge-base', candidate, 'HEAD']);
    if (mergeBase && mergeBase !== headSha) {
      return { base: mergeBase, head: 'HEAD', description: `this branch compared with ${candidate} (since ${mergeBase.slice(0, 7)})` };
    }
    break; // on the default branch itself: fall through to "last commit"
  }
  if (tryRun(dir, ['rev-parse', '--verify', '--quiet', 'HEAD~1^{commit}']) === null) {
    throw new Error('this repository has a single commit, so there is nothing to compare');
  }
  return { base: 'HEAD~1', head: 'HEAD', description: 'the last commit' };
}
