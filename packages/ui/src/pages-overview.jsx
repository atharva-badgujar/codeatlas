import { ArrowRight, Bot, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import React from 'react';
import { KIND_META } from './pages-explore.jsx';
import { formatHash, issuesByFile, sevKey, splitPath } from './logic.js';
import { Path, fmt, plural } from './ui.jsx';

const LANG = { ts: 'TypeScript', js: 'JavaScript', py: 'Python' };
const SEVS = ['major', 'minor', 'nitpick'];

export function Overview({ data, triage }) {
  const { graph, findings, meta } = data;
  const open = findings.filter((f) => !triage[f.id]);
  const by = (s) => open.filter((f) => sevKey(f) === s).length;
  const count = (k) => graph.nodes.filter((n) => n.kind === k).length;
  const langs = graph.nodes.filter((n) => n.kind === 'file').reduce((a, n) => ({ ...a, [n.language ?? '?']: (a[n.language ?? '?'] ?? 0) + 1 }), {});
  const langTotal = Object.values(langs).reduce((a, b) => a + b, 0) || 1;
  const files = [...issuesByFile(findings, triage)].sort((a, b) => b[1].count - a[1].count).slice(0, 8);
  const calls = graph.edges.filter((e) => e.kind === 'calls');
  const unresolved = calls.filter((e) => e.confidence === 'heuristic').length;
  const project = meta.project ?? meta.root;
  const when = meta.scannedAt ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(meta.scannedAt)) : '';
  const needsWork = by('major') + by('minor');
  const q = (parts) => formatHash('issues', { q: ['is:open', ...parts].join(' ') });

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Overview</h1>
          <p><span className="mono" translate="no">{project}</span>{when && <> · scanned {when}</>}</p>
        </div>
        <div className="toolbar">
          <a className="btn" href={formatHash('review')}>Review changes</a>
          <a className="btn primary" href={q([])}>Open issues <span className="counter">{open.length}</span></a>
        </div>
      </div>

      <div className="layout">
        <div className="stack" style={{ gap: 24 }}>
          <section className="box" aria-labelledby="health">
            <div className="box-head"><h2 id="health">Health</h2><span className="grow" /><span className="faint small">{plural(findings.length - open.length, 'dismissed issue')}</span></div>
            <div className="box-body" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
              {needsWork ? <TriangleAlert size={28} color="var(--warn)" aria-hidden="true" /> : <CircleCheck size={28} color="var(--good)" aria-hidden="true" />}
              <div style={{ flex: 1 }}>
                <h2 style={{ fontSize: 20 }}>{needsWork ? `${plural(needsWork, 'issue')} worth fixing` : 'Nothing serious found'}</h2>
                <p className="muted">
                  {fmt(by('major'))} major, {fmt(by('minor'))} minor and {fmt(by('nitpick'))} nitpicks are open. Major means it can break something; nitpicks are tidy-ups.
                </p>
              </div>
              {needsWork > 0 && <a className="btn" href={q([`severity:${by('major') ? 'major' : 'minor'}`])}>Start with {by('major') ? 'major' : 'minor'} <ArrowRight size={14} aria-hidden="true" /></a>}
            </div>
          </section>

          <section className="box" aria-labelledby="types">
            <div className="box-head"><h2 id="types">Open issues by type</h2></div>
            <table className="table">
              <thead><tr><th scope="col">Type</th><th scope="col" className="n">Major</th><th scope="col" className="n">Minor</th><th scope="col" className="n">Nitpick</th><th scope="col" className="n">Total</th></tr></thead>
              <tbody>
                {Object.entries(KIND_META).map(([kind, m]) => {
                  const list = open.filter((f) => f.kind === kind);
                  return (
                    <tr key={kind}>
                      <td><a href={q([`kind:${kind}`])}>{m.label}</a><div className="faint small">{m.hint}</div></td>
                      {SEVS.map((s) => {
                        const n = list.filter((f) => sevKey(f) === s).length;
                        return <td key={s} className="n">{n ? <a href={q([`kind:${kind}`, `severity:${s}`])}>{n}</a> : <span className="faint">0</span>}</td>;
                      })}
                      <td className="n">{list.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section className="box" aria-labelledby="files">
            <div className="box-head"><h2 id="files">Files with the most open issues</h2></div>
            {files.length === 0 && <div className="box-empty">No file has open issues.</div>}
            {files.map(([file, info]) => {
              const { dir, name } = splitPath(file);
              return (
                <a className="box-row" key={file} href={formatHash('code', { file })}>
                  <span className={`sq ${info.worst}`} aria-hidden="true" />
                  <Path dir={dir} name={name} />
                  <span style={{ flex: 1 }} />
                  <span className="counter">{info.count}</span>
                </a>
              );
            })}
          </section>

          <div className="callout">
            <Info size={16} aria-hidden="true" />
            <div>
              {fmt(unresolved)} of {fmt(calls.length)} calls could not be tied to a definition (for example calls on untyped objects); they are left out of the graphs, never guessed.
              {(meta.warnings ?? []).map((w) => <div key={w}>{w}</div>)}
            </div>
          </div>
        </div>

        <aside className="sidebar" aria-label="About this scan">
          <section>
            <h3>About</h3>
            <dl className="kv">
              <dt>Files</dt><dd>{fmt(count('file'))}</dd>
              <dt>Functions</dt><dd>{fmt(count('function'))}</dd>
              <dt>Server routes</dt><dd>{fmt(count('route'))}</dd>
              <dt>Client calls</dt><dd>{fmt(count('endpoint'))}</dd>
              <dt>Imports</dt><dd>{fmt(graph.edges.filter((e) => e.kind === 'imports').length)}</dd>
            </dl>
          </section>
          <section>
            <h3>Languages</h3>
            <div className="bar" role="img" aria-label={Object.entries(langs).map(([l, n]) => `${LANG[l] ?? l} ${n} files`).join(', ')}>
              {Object.entries(langs).map(([l, n]) => <i key={l} className={`c-${l}`} style={{ flex: n }} />)}
            </div>
            <div className="legend">
              {Object.entries(langs).map(([l, n]) => (
                <span key={l}><i className={`c-${l}`} />{LANG[l] ?? l} <span className="mono faint">{((100 * n) / langTotal).toFixed(1)}%</span></span>
              ))}
            </div>
          </section>
          <section>
            <h3>Fix with your AI agent</h3>
            <p className="muted small">Connect Claude Code, Codex, OpenCode or Cursor over MCP and they can read these issues, check callers and confirm fixes.</p>
            <a className="btn sm" href={formatHash('agents')} style={{ alignSelf: 'flex-start' }}><Bot size={14} aria-hidden="true" /> Connect an agent</a>
          </section>
        </aside>
      </div>
    </div>
  );
}
