import crypto from 'node:crypto';
import type { RuntimeEvidence, Source } from '@codeatlas/core';
import type { Coverage } from './parse';

export const contentHash = (text: string): string => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

/**
 * Matches a report's paths (absolute, often from another machine or CI) to the project's files by the longest shared
 * path suffix, and records each matched file's content hash so later edits make its evidence stale.
 */
export function toEvidence(cov: Coverage, projectFiles: string[], source: Source, meta: { importedAt: string; commit?: string }): { evidence: RuntimeEvidence; unmatched: string[] } {
  const bySuffix = new Map<string, string[]>();
  for (const f of projectFiles) {
    const parts = f.split('/');
    for (let i = 0; i < parts.length; i += 1) {
      const suffix = parts.slice(i).join('/');
      bySuffix.set(suffix, [...(bySuffix.get(suffix) ?? []), f]);
    }
  }
  const files: RuntimeEvidence['files'] = {};
  const unmatched: string[] = [];
  for (const [raw, e] of [...cov.files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const parts = raw.replace(/\\/g, '/').split('/').filter(Boolean);
    let match: string | undefined;
    for (let i = 0; i < parts.length && !match; i += 1) {
      const hits = bySuffix.get(parts.slice(i).join('/'));
      if (hits?.length === 1) match = hits[0];
    }
    const text = match ? source.text(match) : undefined;
    if (!match || text === undefined) {
      unmatched.push(raw);
      continue;
    }
    files[match] = {
      hash: contentHash(text),
      covered: [...e.covered].sort((a, b) => a - b),
      uncovered: [...e.uncovered].sort((a, b) => a - b),
      ...(e.tests ? { tests: Object.fromEntries([...e.tests].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, ls]) => [t, [...ls].sort((a, b) => a - b)])) } : {}),
    };
  }
  return { evidence: { format: cov.format, ...meta, files }, unmatched };
}
