import React, { useEffect, useState } from 'react';
import { apiSource } from './api.js';
import { highlightLines, languageOf } from './highlight.js';

const cache = new Map();

/** File text plus syntax tokens, fetched once per file from the local viewer server (or read from a shared file). */
export function loadSource(file) {
  if (!cache.has(file)) {
    cache.set(
      file,
      apiSource(file)
        .then((j) => {
          const lines = j.text.split('\n');
          return { lines, tokens: highlightLines(lines, languageOf(file)) };
        }),
    );
    cache.get(file).catch(() => cache.delete(file));
  }
  return cache.get(file);
}

export function useSource(file) {
  const [state, setState] = useState({ status: 'loading' });
  useEffect(() => {
    if (!file) return undefined;
    let live = true;
    setState({ status: 'loading' });
    loadSource(file)
      .then((s) => live && setState({ status: 'ok', ...s }))
      .catch((e) => live && setState({ status: 'error', message: e.message }));
    return () => {
      live = false;
    };
  }, [file]);
  return state;
}

export const Tokens = ({ tokens }) =>
  tokens.length === 0 ? ' ' : tokens.map((t, j) => (t.c ? <span key={j} className={`tk-${t.c}`}>{t.t}</span> : t.t));

/** A few numbered lines around a location, flagged lines highlighted. */
export function CodeExcerpt({ file, start, end, pad = 3, severity = 'minor' }) {
  const src = useSource(file);
  if (src.status === 'loading') return <div className="code" style={{ padding: 12 }}><span className="faint">Loading…</span></div>;
  if (src.status === 'error') return <div className="code" style={{ padding: 12 }}><span className="faint">Could not read this file ({src.message}).</span></div>;
  const from = Math.max(1, start - pad);
  const to = Math.min(src.lines.length, Math.max(end, start) + pad, from + 40);
  const rows = [];
  for (let n = from; n <= to; n += 1) {
    const hit = n >= start && n <= end;
    rows.push(
      <div key={n} className={hit ? `ln hit ${severity}` : 'ln'}>
        <span className="no" aria-hidden="true">{n}</span>
        <span><Tokens tokens={src.tokens[n - 1]} /></span>
      </div>,
    );
  }
  return <div className="code" translate="no">{rows}</div>;
}
