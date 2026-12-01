import fs from 'node:fs';
import path from 'node:path';
import type { Source } from '@codeatlas/core';

/** Reads a project from disk. Anything that resolves outside `root` (`../x`, absolute paths) is treated as unreadable. */
export function fsSource(root: string): Source {
  const base = path.resolve(root);
  return {
    text(file) {
      const abs = path.resolve(base, file);
      if (abs !== base && !abs.startsWith(base + path.sep)) return undefined;
      try {
        const text = fs.readFileSync(abs, 'utf8');
        return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      } catch {
        return undefined;
      }
    },
  };
}
