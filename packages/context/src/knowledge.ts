import type { Source } from '@codeatlas/core';
import { contentHash } from '@codeatlas/runtime';
import { tokens } from './lexical';
import { answer, Meter, resolve, type Answer, type Ctx } from './symbols';

export type KnowledgeKind = 'decision' | 'owner' | 'readme' | 'marker' | 'note';

/** One piece of engineering knowledge, always with where it comes from. */
export interface Knowledge {
  kind: KnowledgeKind;
  title: string;
  text: string;
  /** Where it is written down (an ADR, a README, a comment) and which code it is about. */
  source: { file: string; line: number };
  about: string[];
  /** For notes: a hash of each cited piece of code when the note was made, so a later change marks the note stale. */
  pins?: Array<{ ref: string; hash: string }>;
  author?: string;
  at?: string;
}

const ADR_DIR = /(^|\/)(adr|adrs|decisions|architecture\/decisions)\//i;
const MARKER = /(?:\/\/|#|\/\*|\*)\s*(TODO|FIXME|HACK|XXX|NOTE|SECURITY|WARNING)\b[:(\s]\s*(.{3,160})/;

const firstHeading = (text: string): string | undefined => /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
const firstParagraph = (text: string): string =>
  text.replace(/^---[\s\S]*?---/, '').split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#') && !p.startsWith('![') && !p.startsWith('[!')) ?? '';

/**
 * Knowledge that is already written down in the repository: decision records (ADRs), CODEOWNERS, folder READMEs, and
 * TODO / FIXME / HACK / NOTE markers in code comments. Each entry keeps the file and line it came from.
 */
export function indexKnowledge(files: string[], source: Source, codeFiles: Set<string>): Knowledge[] {
  const out: Knowledge[] = [];
  for (const f of [...files].sort()) {
    if (/\.md$/i.test(f) && ADR_DIR.test(f)) {
      const text = source.text(f) ?? '';
      const status = /^\s*(?:##\s*)?status\s*:?\s*\n*\s*([A-Za-z]+)/im.exec(text)?.[1];
      const mentioned = [...new Set([...text.matchAll(/`([\w./-]+\.(?:ts|tsx|js|jsx|py|mjs|cjs))`/g)].map((m) => m[1]).filter((p) => codeFiles.has(p) || [...codeFiles].some((c) => c.endsWith(`/${p}`))))];
      out.push({ kind: 'decision', title: `${firstHeading(text) ?? f}${status ? ` (${status.toLowerCase()})` : ''}`, text: firstParagraph(text).slice(0, 400), source: { file: f, line: 1 }, about: mentioned });
    } else if (/(^|\/)CODEOWNERS$/.test(f)) {
      (source.text(f) ?? '').split('\n').forEach((line, i) => {
        const m = /^\s*([^#\s]\S*)\s+(.+)$/.exec(line);
        if (m) out.push({ kind: 'owner', title: `${m[1]} owned by ${m[2].trim()}`, text: line.trim(), source: { file: f, line: i + 1 }, about: [m[1].replace(/^\//, '').replace(/\*+$/, '')] });
      });
    } else if (/(^|\/)README\.md$/i.test(f) && f.includes('/')) {
      const text = source.text(f) ?? '';
      const dir = f.slice(0, f.lastIndexOf('/'));
      const summary = firstParagraph(text);
      if (summary) out.push({ kind: 'readme', title: `${dir}: ${firstHeading(text) ?? 'README'}`, text: summary.slice(0, 400), source: { file: f, line: 1 }, about: [`${dir}/`] });
    } else if (codeFiles.has(f)) {
      (source.text(f) ?? '').split('\n').forEach((line, i) => {
        const m = MARKER.exec(line);
        if (m) out.push({ kind: 'marker', title: `${m[1]} in ${f}:${i + 1}`, text: m[2].replace(/\*\/\s*$/, '').trim(), source: { file: f, line: i + 1 }, about: [f] });
      });
    }
  }
  return out;
}

/** The code a note cites, as text, so its hash can tell later whether that code changed. */
function pinned(ctx: Ctx, ref: string): string | undefined {
  const m = /^(.+?\.[A-Za-z]+):(\d+)(?:-(\d+))?$/.exec(ref);
  if (m) {
    const lines = ctx.source.text(m[1])?.split('\n');
    if (!lines) return undefined;
    return lines.slice(Number(m[2]) - 1, Number(m[3] ?? m[2])).join('\n');
  }
  const hits = resolve(ctx, ref);
  if (hits.length !== 1 || !hits[0].loc) return undefined;
  const lines = ctx.source.text(hits[0].loc.file)?.split('\n') ?? [];
  return lines.slice(hits[0].loc.startLine - 1, hits[0].loc.endLine).join('\n');
}

/** A note an agent (or person) records about the code. Fails when it cites nothing that exists. */
export function makeNote(ctx: Ctx, text: string, evidence: string[], author = 'agent', at = new Date().toISOString()): Knowledge | string {
  const pins: Array<{ ref: string; hash: string }> = [];
  for (const ref of evidence) {
    const code = pinned(ctx, ref);
    if (code === undefined) return `Cannot find "${ref}". Cite code as path/to/file.ts:12, path/to/file.ts:12-30, or a function name.`;
    pins.push({ ref, hash: contentHash(code) });
  }
  if (pins.length === 0) return 'A note needs at least one piece of code as evidence.';
  const about = pins.map((p) => p.ref.replace(/:\d+(-\d+)?$/, ''));
  return { kind: 'note', title: text.split(/[.\n]/)[0].slice(0, 80), text: text.slice(0, 1000), source: { file: about[0], line: 0 }, about, pins, author, at };
}

/** True when any code a note cites has changed (or vanished) since the note was made. */
export function isStale(ctx: Ctx, k: Knowledge): boolean {
  return (k.pins ?? []).some((p) => {
    const code = pinned(ctx, p.ref);
    return code === undefined || contentHash(code) !== p.hash;
  });
}

/**
 * What is known about a file, folder, function or topic: decisions, owners, folder summaries, code markers and notes,
 * most specific first. Notes whose code changed are marked stale instead of being trusted.
 */
export function knowledgeReport(ctx: Ctx, all: Knowledge[], query: string): Answer {
  const meter = new Meter(ctx);
  const q = query.trim();
  const sym = resolve(ctx, q);
  const file = sym.length === 1 ? sym[0].loc?.file : ctx.index.byId.has(`file:${q}`) ? q : undefined;
  const words = new Set(tokens(q));
  const score = (k: Knowledge): number => {
    let s = 0;
    for (const a of k.about) {
      if (file && (a === file || (a.endsWith('/') && file.startsWith(a)) || file.startsWith(`${a}/`))) s += 10;
      if (!file && (a === q || a.startsWith(q) || q.startsWith(a))) s += 8;
    }
    if (sym.length === 1 && k.about.includes(sym[0].name)) s += 10;
    for (const w of tokens(`${k.title} ${k.text}`)) if (words.has(w)) s += 1;
    return s;
  };
  const ranked = all.map((k) => ({ k, s: score(k) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || (a.k.source.file < b.k.source.file ? -1 : 1));
  if (ranked.length === 0) return answer(`Nothing recorded about "${query}". Decisions (ADRs), CODEOWNERS, folder READMEs, code markers (TODO, FIXME, HACK, NOTE) and notes are searched; add one with codeatlas_note.`, meter);
  const label = { decision: 'decision', owner: 'owner', readme: 'folder', marker: 'marker', note: 'note' } as const;
  const lines = [`Known about ${query} (${ranked.length}):`];
  for (const { k } of ranked.slice(0, 12)) {
    meter.touch(k.source.file);
    const stale = k.kind === 'note' && isStale(ctx, k);
    lines.push(`- [${label[k.kind]}${stale ? ', stale: the code it cites has changed' : ''}] ${k.title}  ${k.source.line ? `${k.source.file}:${k.source.line}` : (k.pins ?? []).map((p) => p.ref).join(', ')}`);
    if (k.text && k.text !== k.title && k.kind !== 'owner') lines.push(`    ${k.text.replace(/\s+/g, ' ').slice(0, 220)}`);
  }
  if (ranked.length > 12) lines.push(`… ${ranked.length - 12} more`);
  return answer(lines.join('\n'), meter);
}
