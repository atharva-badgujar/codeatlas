import { ChevronDown, ChevronRight, FileCode, Folder } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { Tokens, useSource } from './code.jsx';
import { formatHash, issuesByFile, severityOf, sevKey, splitPath } from './logic.js';
import { Empty, Path, SearchField, plural } from './ui.jsx';

const CHUNK = 200;
const RANK = { major: 0, minor: 1, nitpick: 2 };

function buildTree(paths) {
  const root = { dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split('/');
    let cur = root;
    parts.slice(0, -1).forEach((part, i) => {
      const key = parts.slice(0, i + 1).join('/');
      if (!cur.dirs.has(part)) cur.dirs.set(part, { path: key, dirs: new Map(), files: [] });
      cur = cur.dirs.get(part);
    });
    cur.files.push(p);
  }
  return root;
}

export function CodePage({ data, triage, params, setParams }) {
  const counts = useMemo(() => issuesByFile(data.findings, triage), [data, triage]);
  const files = useMemo(() => data.graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name).sort(), [data]);
  const [filter, setFilter] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(counts.size > 0);
  const [closed, setClosed] = useState(() => new Set());
  const file = params.file || [...counts.keys()].sort()[0] || files[0];
  const line = params.line ? Number(params.line) : null;

  const visible = files.filter((f) => (!onlyIssues || counts.has(f) || f === file) && f.toLowerCase().includes(filter.toLowerCase()));
  const tree = useMemo(() => buildTree(visible), [visible.join('|')]);
  const toggle = (p) => setClosed((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });

  const renderDir = (node, depth) => [
    ...[...node.dirs.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([name, d]) => {
      const isClosed = closed.has(d.path) && !filter;
      return [
        <button type="button" key={`d:${d.path}`} className="trow" style={{ paddingLeft: 12 + depth * 14 }} onClick={() => toggle(d.path)} aria-expanded={!isClosed}>
          {isClosed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <Folder size={14} aria-hidden="true" /><span className="nm">{name}</span>
        </button>,
        ...(isClosed ? [] : renderDir(d, depth + 1)),
      ];
    }),
    ...node.files.map((f) => {
      const c = counts.get(f);
      return (
        <a key={f} className="trow" href={formatHash('code', { file: f })} aria-current={f === file} style={{ paddingLeft: 26 + depth * 14 }}>
          <FileCode size={14} aria-hidden="true" />
          <span className="nm">{splitPath(f).name}</span>
          {c && <span className={`cnt ${c.worst}`} title={`${plural(c.count, 'open issue')}`}>{c.count}</span>}
        </a>
      );
    }),
  ];

  return (
    <div className="codepage">
      <nav className="tree" aria-label="Files">
        <div className="tree-tools">
          <SearchField label="Filter files" placeholder="Filter files…" value={filter} onChange={setFilter} />
          <label className="check small"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Only files with issues ({counts.size})</label>
        </div>
        <div className="tree-list">{visible.length ? renderDir(tree, 0) : <p className="faint small" style={{ padding: 12 }}>No files match.</p>}</div>
      </nav>
      {file ? <Viewer key={file} file={file} line={line} data={data} triage={triage} /> : <div className="box-empty"><Empty icon={FileCode} title="No files">This scan found no source files.</Empty></div>}
    </div>
  );
}

function Viewer({ file, line, data, triage }) {
  const src = useSource(file);
  const notes = useMemo(() => {
    const at = new Map();
    const hits = new Map();
    for (const f of data.findings) {
      if (triage[f.id]) continue;
      for (const l of f.evidence) {
        if (l.file !== file) continue;
        at.set(l.endLine, [...(at.get(l.endLine) ?? []), { f, l }]);
        for (let n = l.startLine; n <= l.endLine; n += 1) {
          const cur = hits.get(n);
          if (!cur || RANK[sevKey(f)] < RANK[cur]) hits.set(n, sevKey(f));
        }
      }
    }
    return { at, hits, count: new Set([...at.values()].flat().map((x) => x.f.id)).size };
  }, [data, triage, file]);

  useEffect(() => {
    if (src.status !== 'ok') return;
    const target = line ?? Math.min(...[...notes.hits.keys()], Infinity);
    if (Number.isFinite(target)) document.getElementById(`L${target}`)?.scrollIntoView({ block: 'center' });
  }, [src.status, line, file]);

  const { dir, name } = splitPath(file);
  const chunks = [];
  if (src.status === 'ok') {
    for (let s = 0; s < src.lines.length; s += CHUNK) {
      const rows = [];
      for (let n = s + 1; n <= Math.min(src.lines.length, s + CHUNK); n += 1) {
        const hit = notes.hits.get(n);
        rows.push(
          <div key={n} id={`L${n}`} className={`ln${hit ? ` hit ${hit}` : ''}${n === line ? ' target' : ''}`}>
            <span className="no" aria-hidden="true">{n}</span>
            <span><Tokens tokens={src.tokens[n - 1]} /></span>
          </div>,
        );
        for (const { f, l } of notes.at.get(n) ?? []) {
          const sev = severityOf(f);
          rows.push(
            <div key={`${n}:${f.id}:${l.startLine}`} className={`annot ${sev.cls}`} role="note">
              <div className="annot-head"><span className={`sq ${sev.cls}`} aria-hidden="true" /><span className={`sev ${sev.cls}`}>{sev.label}</span> · {sev.kind} · lines {l.startLine}–{l.endLine}</div>
              <div className="annot-body">
                <a href={formatHash('issue', { id: f.id })}>{f.title}</a>
                <span className="muted small">{f.detail}</span>
              </div>
            </div>,
          );
        }
      }
      chunks.push(<div className="chunk" key={s}>{rows}</div>);
    }
  }

  return (
    <section className="viewer" aria-label={`Source of ${file}`}>
      <div className="viewer-head">
        <Path dir={dir} name={name} />
        {src.status === 'ok' && <span className="faint small mono">{plural(src.lines.length, 'line')}</span>}
        {notes.count > 0 && <a className="btn sm" href={formatHash('issues', { q: `is:open file:${file}` })}>{plural(notes.count, 'open issue')}</a>}
      </div>
      {src.status === 'loading' && <p className="faint" style={{ padding: 16 }}>Loading…</p>}
      {src.status === 'error' && <p className="muted" style={{ padding: 16 }}>Could not read this file ({src.message}).</p>}
      {src.status === 'ok' && <div className="code" translate="no">{chunks}</div>}
    </section>
  );
}
