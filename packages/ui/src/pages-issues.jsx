import { ArrowLeft, Bot, ChevronDown, ChevronLeft, ChevronRight, CircleDot, Copy, ExternalLink, Search, SearchX, X } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CodeExcerpt } from './code.jsx';
import { KIND_META } from './pages-explore.jsx';
import { agentPrompt, filterIssues, formatHash, parseQuery, setQueryToken, severityOf, sevKey, shortTitle, splitPath } from './logic.js';
import { CERTAINTY_HELP, Empty, Path, plural } from './ui.jsx';

const DEFAULT_Q = 'is:open';
const REASONS = { false_positive: 'False positive', wont_fix: 'Won’t fix', intentional: 'Intentional' };
const shortId = (id) => id.split(':').pop().slice(0, 7);

function Menu({ label, items, current, onPick }) {
  const ref = useRef(null);
  return (
    <details className="menu" ref={ref}>
      <summary className="btn">{label} <ChevronDown size={14} aria-hidden="true" /></summary>
      <div className="menu-pop" role="menu">
        <div className="hd">{label}</div>
        {items.map(([value, text]) => (
          <button key={value || 'any'} type="button" role="menuitemradio" aria-checked={current === value} onClick={() => { onPick(value); ref.current.open = false; }}>
            {text}
          </button>
        ))}
      </div>
    </details>
  );
}

const Labels = ({ f }) => {
  const sev = severityOf(f);
  return (
    <>
      <span className={`label ${sev.cls}`}>{sev.label.toLowerCase()}</span>
      <span className="label">{f.kind}</span>
    </>
  );
};

/* ------------------------------------------------------------------ list */

export function IssuesPage({ data, triage, params, setParams }) {
  const q = params.q ?? DEFAULT_Q;
  const sort = params.sort ?? 'severity';
  const query = parseQuery(q);
  const list = useMemo(() => filterIssues(data.findings, triage, query, sort), [data, triage, q, sort]);
  const countState = (state) => filterIssues(data.findings, triage, { ...query, state }, sort).length;
  const listRef = useRef(null);
  const input = useRef(null);
  const setQ = (v) => setParams({ q: v });

  // j/k move through the list, Enter opens (native link), / is search.
  useEffect(() => {
    const onKey = (e) => {
      if (/^(input|textarea|select)$/i.test(document.activeElement?.tagName ?? '') || e.metaKey || e.ctrlKey) return;
      if (e.key !== 'j' && e.key !== 'k') return;
      const rows = [...(listRef.current?.querySelectorAll('[data-row]') ?? [])];
      if (!rows.length) return;
      const i = rows.indexOf(document.activeElement);
      const next = rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + (e.key === 'j' ? 1 : -1)))];
      e.preventDefault();
      next.focus();
      next.scrollIntoView({ block: 'nearest' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Issues</h1>
          <p>Everything the scan found, most serious first. Filter with the bar, open one to see the code and a fix prompt for your AI agent.</p>
        </div>
      </div>

      <div className="qbar">
        <div className="field">
          <Search size={15} aria-hidden="true" />
          <input ref={input} type="search" name="q" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter issues" placeholder="is:open severity:major kind:duplicate file:src/…" autoComplete="off" spellCheck={false} />
          {q !== DEFAULT_Q && <button type="button" className="btn quiet icon sm clear" aria-label="Reset filters" onClick={() => setQ(DEFAULT_Q)}><X size={14} aria-hidden="true" /></button>}
        </div>
        <Menu label="Severity" current={query.severity} onPick={(v) => setQ(setQueryToken(q, 'severity', v))} items={[['', 'Any severity'], ['major', 'Major'], ['minor', 'Minor'], ['nitpick', 'Nitpick']]} />
        <Menu label="Type" current={query.kind} onPick={(v) => setQ(setQueryToken(q, 'kind', v))} items={[['', 'Any type'], ...Object.entries(KIND_META).map(([k, m]) => [k, m.label])]} />
        <Menu label="Sort" current={sort} onPick={(v) => setParams({ sort: v === 'severity' ? '' : v })} items={[['severity', 'Most serious'], ['file', 'File'], ['kind', 'Type']]} />
      </div>

      <section className="box" aria-label="Issue list">
        <div className="box-head">
          <nav className="statebar" aria-label="Open or dismissed">
            <a href={formatHash('issues', { q: setQueryToken(q, 'is', 'open'), sort: params.sort })} aria-current={query.state === 'open'}><CircleDot size={16} aria-hidden="true" /> {countState('open')} Open</a>
            <a href={formatHash('issues', { q: setQueryToken(q, 'is', 'dismissed'), sort: params.sort })} aria-current={query.state === 'dismissed'}><X size={16} aria-hidden="true" /> {countState('dismissed')} Dismissed</a>
          </nav>
          <span className="grow" />
          <span className="faint small num" aria-live="polite">{plural(list.length, 'issue')}</span>
        </div>
        <div ref={listRef}>
          {list.length === 0 && (
            <div className="box-empty"><Empty icon={SearchX} title={query.state === 'dismissed' ? 'Nothing dismissed' : 'No issues match'}>Change the filter, or reset it to see all open issues.</Empty></div>
          )}
          {list.map((f) => {
            const at = f.evidence[0];
            const files = new Set(f.evidence.map((l) => l.file)).size;
            return (
              <a key={f.id} data-row className={`issue-row ${triage[f.id] ? 'dismissed' : sevKey(f)}`} href={formatHash('issue', { id: f.id, from: q })}>
                <span className="rid" translate="no">#{shortId(f.id)}</span>
                <div style={{ minWidth: 0 }}>
                  <span className="t" title={f.title}>{shortTitle(f.title)}</span>
                  <span className="labels"><Labels f={f} /></span>
                  <div className="meta" translate="no">
                    {at ? `${at.file}:${at.startLine}` : ''} · {f.certainty}{triage[f.id] ? ` · dismissed: ${REASONS[triage[f.id].reason]}` : ''}
                  </div>
                </div>
                <span className="right">{files > 1 ? `${files} files` : ''}</span>
              </a>
            );
          })}
        </div>
      </section>
      <div className="hint-keys"><span><span className="kbd">j</span> <span className="kbd">k</span> move</span><span><span className="kbd">↵</span> open</span><span><span className="kbd">/</span> search everything</span></div>
    </div>
  );
}

/* ------------------------------------------------------------------ one issue */

export function IssuePage({ data, triage, params, onTriage, copy }) {
  const f = data.findings.find((x) => x.id === params.id);
  const from = params.from ?? DEFAULT_Q;
  const siblings = useMemo(() => filterIssues(data.findings, triage, parseQuery(from)), [data, triage, from]);
  const [reason, setReason] = useState('false_positive');
  const [note, setNote] = useState('');

  if (!f) {
    return (
      <div className="container">
        <div className="box box-empty"><Empty icon={SearchX} title="This issue no longer exists">It may have been fixed in a newer scan.</Empty></div>
        <a href={formatHash('issues')}><ArrowLeft size={14} aria-hidden="true" /> Back to issues</a>
      </div>
    );
  }
  const sev = severityOf(f);
  const t = triage[f.id];
  const i = siblings.findIndex((x) => x.id === f.id);
  const prev = i > 0 ? siblings[i - 1] : null;
  const next = i >= 0 && i < siblings.length - 1 ? siblings[i + 1] : null;
  const files = [...new Set(f.evidence.map((l) => l.file))];
  const prompt = agentPrompt({ title: f.title, file: f.evidence[0]?.file, line: f.evidence[0]?.startLine, body: f.detail });
  const graphLink =
    f.kind === 'unused-function' ? formatHash('graph', { g: 'calls', focus: f.nodeIds[0] })
      : f.kind === 'import-cycle' ? formatHash('graph', { g: 'deps', cycles: '1' })
        : f.kind === 'unmatched-endpoint' ? formatHash('graph', { g: 'flow', focus: f.nodeIds[0] })
          : f.kind === 'auth-issue' && f.nodeIds[0].startsWith('fn:') ? formatHash('graph', { g: 'calls', focus: f.nodeIds[0] })
            : f.kind === 'auth-issue' && f.nodeIds[0].startsWith('route:') ? formatHash('graph', { g: 'flow', focus: f.nodeIds[0] })
              : null;

  return (
    <div className="container">
      <div className="toolbar">
        <a className="btn sm" href={formatHash('issues', { q: from })}><ArrowLeft size={14} aria-hidden="true" /> Issues</a>
        <span className="grow" />
        {i >= 0 && <span className="faint small mono">{i + 1} / {siblings.length}</span>}
        <a className="btn sm icon" aria-label="Previous issue" aria-disabled={!prev} href={prev ? formatHash('issue', { id: prev.id, from }) : undefined}><ChevronLeft size={16} aria-hidden="true" /></a>
        <a className="btn sm icon" aria-label="Next issue" aria-disabled={!next} href={next ? formatHash('issue', { id: next.id, from }) : undefined}><ChevronRight size={16} aria-hidden="true" /></a>
      </div>

      <div className="pagehead" style={{ display: 'block' }}>
        <div className="issue-title"><h1 title={f.title}>{shortTitle(f.title)}</h1><span className="id">#{shortId(f.id)}</span></div>
        <div className="issue-meta">
          <span className={`state ${t ? 'dismissed' : 'open'}`}>{t ? <X size={15} aria-hidden="true" /> : <CircleDot size={15} aria-hidden="true" />}{t ? 'Dismissed' : 'Open'}</span>
          <Labels f={f} />
          <span>{sev.kind} · found in {plural(files.length, 'file')}</span>
        </div>
      </div>

      <div className="layout">
        <div className="timeline">
          <div className="tl-item">
            <span className="avatar" aria-hidden="true"><Bot size={18} /></span>
            <article className="comment">
              <div className="comment-top"><strong>codeatlas</strong> flagged this · how sure: <strong>{f.certainty}</strong></div>
              <div className="comment-body">
                <p>{f.detail}</p>
                <p className="muted small">{CERTAINTY_HELP[f.certainty]}</p>
              </div>
            </article>
          </div>

          {f.evidence.slice(0, 12).map((l, k) => {
            const { dir, name } = splitPath(l.file);
            return (
              <div className="tl-item" key={`${l.file}${l.startLine}${k}`}>
                <span aria-hidden="true" />
                <section className="codefile" aria-label={`Evidence in ${l.file}`}>
                  <div className="codefile-head">
                    <Path dir={dir} name={name} />
                    <span className="faint small mono">{l.endLine > l.startLine ? `L${l.startLine}–${l.endLine}` : `L${l.startLine}`}</span>
                    <a className="btn sm" href={formatHash('code', { file: l.file, line: l.startLine })}><ExternalLink size={13} aria-hidden="true" /> Open in Code</a>
                  </div>
                  <CodeExcerpt file={l.file} start={l.startLine} end={l.endLine} severity={sevKey(f)} />
                </section>
              </div>
            );
          })}

          <div className="tl-item">
            <span className="avatar" aria-hidden="true"><Bot size={18} /></span>
            <article className="comment">
              <div className="comment-top"><strong>Fix it with an AI agent</strong></div>
              <div className="comment-body">
                <pre className="snippet" style={{ margin: 0 }}>{prompt}</pre>
                <div className="toolbar">
                  <button type="button" className="btn sm" onClick={() => copy(prompt, 'Prompt copied')}><Copy size={13} aria-hidden="true" /> Copy prompt</button>
                  <span className="faint small">Agents connected over MCP can read it themselves: <code>codeatlas_get_finding</code> with id <code>{f.id}</code>.</span>
                </div>
              </div>
            </article>
          </div>
        </div>

        <aside className="sidebar" aria-label="Issue details">
          <section>
            <h3>Severity</h3>
            <div><span className={`label ${sev.cls}`}>{sev.label.toLowerCase()}</span> <span className="muted small">{sev.kind}</span></div>
          </section>
          <section>
            <h3>How sure</h3>
            <p className="muted small"><strong className="mono" style={{ color: 'var(--ink)' }}>{f.certainty}</strong> · {CERTAINTY_HELP[f.certainty]}</p>
          </section>
          <section>
            <h3>Files</h3>
            {files.map((file) => <a key={file} className="mono small" href={formatHash('code', { file })} style={{ overflowWrap: 'anywhere' }}>{file}</a>)}
          </section>
          <section>
            <h3>Triage</h3>
            {t ? (
              <>
                <p className="muted small">Dismissed as <strong style={{ color: 'var(--ink)' }}>{REASONS[t.reason]}</strong>{t.note ? `: ${t.note}` : ''}.</p>
                <button type="button" className="btn sm" onClick={() => onTriage(f.id, 'open')}>Reopen issue</button>
              </>
            ) : (
              <>
                <label className="small muted" htmlFor="reason">Not worth fixing? Dismiss it with a reason.</label>
                <select id="reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
                  {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <textarea className="input" name="note" aria-label="Note (optional)" placeholder="Note (optional)…" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
                <button type="button" className="btn sm danger" onClick={() => onTriage(f.id, 'dismissed', reason, note)}>Dismiss issue</button>
              </>
            )}
          </section>
          <section>
            <div className="toolbar">
              <button type="button" className="btn sm" onClick={() => copy(f.id, 'Issue id copied')}><Copy size={13} aria-hidden="true" /> Copy id</button>
              {graphLink && <a className="btn sm" href={graphLink}>Show in graph</a>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
