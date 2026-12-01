import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * Where results go when the user does not say: a per-repo folder in the user's cache directory,
 * never inside the repository being analysed.
 */
export function workDir(repoDir: string, kind: 'scan' | 'review'): string {
  const home = process.env.CODEATLAS_HOME ?? path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'codeatlas');
  const abs = path.resolve(repoDir);
  const id = `${path.basename(abs) || 'root'}-${crypto.createHash('sha1').update(abs).digest('hex').slice(0, 8)}`;
  return path.join(home, id, kind);
}

/** True when `child` is `parent` or lies below it. */
export const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
