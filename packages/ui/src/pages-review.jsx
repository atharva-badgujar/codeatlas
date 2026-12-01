import { ArrowRight, Bot, ChevronRight, CircleCheck, Copy, GitPullRequest, Lightbulb, TriangleAlert } from 'lucide-react';
import React, { useMemo } from 'react';
import GraphCanvas from './GraphCanvas.jsx';
import { functionsModel } from './graphModels.js';
import { COMMENT_SEVERITY, agentPrompt, callNeighbourhood, changeTour, formatHash, parseSnippet, reviewEffort, splitPath } from './logic.js';
import { Empty, Path, plural } from './ui.jsx';

/** Renders `backticked` words as code; comment text is otherwise plain. */
const Inline = ({ text }) =>
  text.split(/(`[^`]+`)/g).map((part, i) => (part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part));

const LabelLine = ({ sev, icon: Icon = TriangleAlert }) => (
  <span className="label-line">
    <Icon size={15} aria-hidden="true" />
    <span>{sev.kind}</span>
    <span className="sep" aria-hidden="true">|</span>
    <span className={`sev ${sev.cls}`}>{sev.label}</span>
  </span>
);

function AgentPrompt({ text, copy }) {
  return (
    <details className="agentbox">
      <summary><ChevronRight size={14} aria-hidden="true" /> Prompt for AI agents</summary>
      <pre>{text}</pre>
      <div className="copyrow"><button type="button" className="btn sm" onClick={() => copy(text, 'Prompt copied')}><Copy size={13} aria-hidden="true" /> Copy prompt</button></div>
    </details>
  );
}

function CodeSnippet({ lines, line }) {
  const rows = parseSnippet(lines);
  if (rows.length === 0) return null;
  return (
    <div className="codeblock" role="group" aria-label="Code excerpt" translate="no">
      {rows.map((r, i) => (
        <div key={`${r.no}-${i}`} className={r.no === line ? 'row target' : 'row'}>
          <span className="no" aria-hidden="true">{r.no || ''}</span>
          <span>{r.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

function ChangedCode({ data, review, go }) {
  const { ids, all } = useMemo(() => {
    const changed = new Set();
    for (const f of [...review.functions.modified, ...review.functions.added].slice(0, 6)) {
      const n = data.graph.nodes.find((x) => x.kind === 'function' && x.loc?.file === f.file && x.name === f.name);
      if (n) changed.add(n.id);
    }
    const every = new Set(changed);
    for (const id of changed) callNeighbourhood(data, id, { depth: 1, cap: 8 }).ids.forEach((x) => every.add(x));
    return { ids: changed, all: [...every].slice(0, 22) };
  }, [data, review]);
  const model = useMemo(() => functionsModel(data, all, ids), [data, all, ids]);
  if (ids.size === 0) return <p className="muted">No function-level changes to draw.</p>;
  return (
    <div style={{ height: 380, display: 'flex' }}>
      <GraphCanvas {...model} matchIds={ids} minInitialZoom={0.75} label="Changed functions and the code around them"
        onSelect={(id) => { const n = id && data.byId.get(id); if (n?.loc) go('code', { file: n.loc.file, line: n.loc.startLine }); }}
        legend={[{ label: 'Changed', color: '--warn' }, { label: 'Neighbour', color: '--k-fn' }, { label: 'Calls', line: 'out' }]} />
    </div>
  );
}

export function ReviewEmpty({ data, copy }) {
  const project = data.meta.project ?? data.meta.root;
  const cmd = `codeatlas review ${project} --open`;
  return (
    <div className="container">
      <div className="pagehead"><div><h1>Review</h1><p>Review a change the way a reviewer would: what it adds, what it breaks, what it affects.</p></div></div>
      <div className="box box-body">
        <Empty icon={GitPullRequest} title="No review in this scan">
          Run this to review your uncommitted changes, or this branch against main, then open it here:
        </Empty>
        <div className="codecopy" style={{ maxWidth: 720, margin: '16px auto 0' }}>
          <pre translate="no">{cmd}</pre>
          <button type="button" className="btn sm" onClick={() => copy(cmd, 'Command copied')}><Copy size={13} aria-hidden="true" /> Copy</button>
        </div>
        <p className="faint small" style={{ textAlign: 'center', marginTop: 12 }}>Connected agents can do the same with the <code>codeatlas_review_changes</code> tool.</p>
      </div>
    </div>
  );
}

export function ReviewPage({ data, go, copy }) {
  const r = data.review;
  const s = r.summary;
  const effort = reviewEffort(s);
  const ref = (name, sha) => (sha ? `${name} @ ${sha.slice(0, 7)}` : name);
  const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);
  const fnBits = [s.functionsAdded && `adds ${plural(s.functionsAdded, 'function')}`, s.functionsModified && `changes ${s.functionsModified}`, s.functionsRemoved && `removes ${s.functionsRemoved}`].filter(Boolean);
  const routeBits = [s.routesAdded && `adds ${plural(s.routesAdded, 'route')}`, s.routesRemoved && `removes ${plural(s.routesRemoved, 'route')}`].filter(Boolean);
  const openCode = (file, line) => go('code', { file, line });

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Review <span className="faint mono" style={{ fontWeight: 400, fontSize: 20 }}>{r.base} → {r.head}</span></h1>
          <p>Structural review computed from both versions of the code. No AI was involved.</p>
        </div>
        <div className="toolbar">
          {r.architecture && <a className="btn" href={formatHash('system', { diff: '1' })}>See it on the map</a>}
          <button type="button" className="btn primary" onClick={() => copy(data.reviewMarkdown, 'Review copied as Markdown')}><Copy size={14} aria-hidden="true" /> Copy as Markdown</button>
        </div>
      </div>

      <div className="layout">
        <div className="timeline">
          <div className="tl-item">
            <span className="avatar" aria-hidden="true"><GitPullRequest size={17} /></span>
            <article className="comment">
              <div className="comment-top">
                <strong>codeatlas</strong> reviewed
                <span className="refs"><span className="chip mono" translate="no">{ref(r.base, r.baseSha)}</span><ArrowRight size={13} aria-hidden="true" /><span className="chip accent mono" translate="no">{ref(r.head, r.headSha)}</span></span>
              </div>
              <div className="comment-body">
                <h2>Walkthrough</h2>
                <p>
                  This change touches {plural(s.filesChanged, 'file')}.
                  {fnBits.length > 0 && <> It {list(fnBits)}.</>}
                  {routeBits.length > 0 && <> It {list(routeBits)}.</>}{' '}
                  {s.newFindings > 0 ? <>It introduces <strong>{plural(s.newFindings, 'new finding')}</strong></> : <>It introduces <strong>no new findings</strong></>}
                  {s.resolvedFindings > 0 ? <> and resolves {s.resolvedFindings}.</> : '.'}
                </p>
              </div>
            </article>
          </div>

          {(() => {
            const tour = changeTour(data);
            if (tour.length < 2) return null;
            return (
              <section className="box" aria-labelledby="tour">
                <div className="box-head"><h2 id="tour">Read it in this order</h2><span className="grow" /><span className="faint small">entry points first, then what they call</span></div>
                <ol className="tour">
                  {tour.slice(0, 30).map((s, i) => (
                    <li key={`${s.file}:${s.name}`}>
                      <span className="n">{i + 1}</span>
                      <div>
                        <a href={formatHash('code', { file: s.file, line: s.line })} translate="no"><strong>{s.name}</strong></a>{' '}
                        <span className={`chip ${s.status === 'added' ? 'accent' : ''}`}>{s.status}</span>{' '}
                        <span className="faint small mono">{s.file}:{s.line}</span>
                        {s.calls.length > 0 && <div className="small muted">then calls {s.calls.join(', ')}</div>}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })()}

          <section className="box" aria-labelledby="changes">
            <div className="box-head"><h2 id="changes">Changes</h2></div>
            {r.files.length === 0 ? <div className="box-empty">No file changes.</div> : (
              <table className="table">
                <thead><tr><th scope="col">File</th><th scope="col">Change</th><th scope="col" className="n">Functions +/~/−</th><th scope="col" className="n">New findings</th></tr></thead>
                <tbody>
                  {r.files.slice(0, 40).map((f) => (
                    <tr key={f.file}>
                      <td><button type="button" className="link" disabled={f.status === 'deleted'} onClick={() => openCode(f.file)}><Path dir={splitPath(f.file).dir} name={splitPath(f.file).name} /></button></td>
                      <td><span className={`label ${f.status === 'added' ? 'good' : f.status === 'deleted' ? 'major' : ''}`}>{f.status}</span></td>
                      <td className="n">{f.functionsAdded}/{f.functionsModified}/{f.functionsRemoved}</td>
                      <td className="n">{f.newFindings || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="box" aria-labelledby="graph">
            <div className="box-head"><h2 id="graph">Changed code and its neighbours</h2></div>
            <div className="box-body"><ChangedCode data={data} review={r} go={go} /></div>
          </section>

          {r.impact.some((i) => i.score > 0) && (
            <section className="box" aria-labelledby="impact">
              <div className="box-head"><h2 id="impact">What the change can affect</h2></div>
              <table className="table">
                <thead><tr><th scope="col">Function</th><th scope="col" className="n">Callers</th><th scope="col">Routes reached</th><th scope="col" className="n">Client calls</th></tr></thead>
                <tbody>
                  {r.impact.filter((i) => i.score > 0).slice(0, 10).map((i) => (
                    <tr key={`${i.file}${i.name}${i.line}`}>
                      <td><button type="button" className="link" onClick={() => openCode(i.file, i.line)}><strong translate="no">{i.name}</strong></button> <span className="label">{i.status}</span><div className="mono faint small" translate="no">{i.file}:{i.line}</div></td>
                      <td className="n">{i.callers}</td>
                      <td className="small">{i.routes.slice(0, 2).join(', ') || '–'}</td>
                      <td className="n">{i.clientCalls.length || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <h2>Comments <span className="counter">{r.comments.length}</span></h2>
          {r.comments.length === 0 && <div className="box box-empty"><Empty icon={CircleCheck} title="Nothing to flag">This change adds no new problems and no high-impact edits.</Empty></div>}
          {r.comments.map((c, i) => {
            const sev = COMMENT_SEVERITY[c.severity];
            const { dir, name } = splitPath(c.file);
            return (
              <article className="comment" key={`${c.file}${c.line}${i}`} aria-label={c.title}>
                <div className="comment-top">
                  <span className="avatar sm" aria-hidden="true"><Bot size={12} /></span>
                  <LabelLine sev={sev} icon={c.severity === 'info' ? Lightbulb : TriangleAlert} />
                  <span className="where"><button type="button" className="link" onClick={() => openCode(c.file, c.line)}><Path dir={dir} name={`${name}:${c.line}`} /></button></span>
                </div>
                <div className="comment-body">
                  <h3 className="c-title">{c.title}</h3>
                  <p className="muted"><Inline text={c.body} /></p>
                  <CodeSnippet lines={c.snippet} line={c.line} />
                  <AgentPrompt copy={copy} text={agentPrompt({ title: c.title, file: c.file, line: c.line, body: c.body })} />
                </div>
              </article>
            );
          })}

          <details className="box">
            <summary className="box-head" style={{ cursor: 'pointer', listStyle: 'none' }}><ChevronRight size={14} aria-hidden="true" /> <h2>Markdown for a pull request comment</h2></summary>
            <div className="box-body"><pre className="snippet" style={{ maxHeight: 360, margin: 0 }}>{data.reviewMarkdown}</pre></div>
          </details>
        </div>

        <aside className="sidebar" aria-label="Review summary">
          <section>
            <h3>Summary</h3>
            <dl className="kv">
              <dt>Files changed</dt><dd>{s.filesChanged}</dd>
              <dt>Functions</dt><dd>+{s.functionsAdded} ~{s.functionsModified} −{s.functionsRemoved}</dd>
              <dt>Routes</dt><dd>+{s.routesAdded} −{s.routesRemoved}</dd>
              <dt>New findings</dt><dd style={{ color: s.newFindings ? 'var(--bad)' : undefined }}>{s.newFindings}</dd>
              <dt>Resolved</dt><dd style={{ color: s.resolvedFindings ? 'var(--good)' : undefined }}>{s.resolvedFindings}</dd>
            </dl>
          </section>
          <section>
            <h3>Review effort</h3>
            <div className="effort">
              <span className="meter" role="img" aria-label={`${effort.level} out of 5`}>{[1, 2, 3, 4, 5].map((n) => <i key={n} className={n <= effort.level ? 'on' : ''} />)}</span>
              <strong>{effort.label}</strong><span className="faint small">about {effort.minutes}&nbsp;min</span>
            </div>
          </section>
          {r.resolvedFindings.length > 0 && (
            <section>
              <h3>Resolved by this change</h3>
              {r.resolvedFindings.slice(0, 10).map((f) => <div key={f.id} className="small"><span className="label good">fixed</span> {f.title}</div>)}
            </section>
          )}
          <section>
            <h3>Let an agent fix it</h3>
            <p className="muted small">Each comment has a ready prompt, or connect your agent and ask it to run <code>codeatlas_review_changes</code>.</p>
            <a className="btn sm" href={formatHash('agents')} style={{ alignSelf: 'flex-start' }}>Connect an agent</a>
          </section>
        </aside>
      </div>
    </div>
  );
}
