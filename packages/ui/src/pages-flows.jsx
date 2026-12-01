import { flowDiagram, listRoutes, renderSvg } from '@codeatlas/architecture';
import { Info, Radio, SearchX } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { CodeExcerpt } from './code.jsx';
import { SvgDiagram } from './diagram.jsx';
import { formatHash, splitPath } from './logic.js';
import { Empty, Path, SearchField, plural } from './ui.jsx';

const verbOf = (name) => name.split(' ')[0];
const pathOf = (name) => name.slice(name.indexOf(' ') + 1);

/** One step in words: who does what to whom. */
function narrate(step, titles) {
  const from = titles.get(step.from) ?? 'Something';
  const to = titles.get(step.to) ?? 'something';
  if (step.kind === 'http') return `${from} sends ${step.label} to ${to}.`;
  return step.from === step.to ? `${step.label} runs in ${to}.` : `${from} calls ${step.label} in ${to}.`;
}

/** Follow one request through the code: who sends it, what answers, and everything that answer calls. */
export function FlowsPage({ data, params, setParams }) {
  const routes = useMemo(() => listRoutes(data.graph), [data.graph]);
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? routes.filter((r) => `${r.name} ${r.file}`.toLowerCase().includes(s)) : routes;
  }, [routes, q]);

  // How much happens on each route, so the list shows where the substance is and the page opens on the richest one.
  const stepCounts = useMemo(() => {
    const counts = new Map();
    for (const r of routes.slice(0, 300)) counts.set(r.id, flowDiagram(data.graph, r.id, { index: data.index, name: data.architecture.name })?.steps.length ?? 0);
    return counts;
  }, [routes, data]);
  const richest = useMemo(() => routes.reduce((best, r) => ((stepCounts.get(r.id) ?? 0) > (stepCounts.get(best?.id) ?? -1) ? r : best), routes[0])?.id, [routes, stepCounts]);
  const focus = params.route && routes.some((r) => r.id === params.route) ? params.route : richest;
  const diagram = useMemo(
    () => (focus ? flowDiagram(data.graph, focus, { index: data.index, name: data.architecture.name }) : undefined),
    [data, focus],
  );
  const svg = useMemo(() => (diagram ? renderSvg(diagram, { theme: 'inherit', title: false }) : ''), [diagram]);
  const route = routes.find((r) => r.id === focus);
  const step = params.step === undefined || params.step === '' ? null : Number(params.step);
  const titles = useMemo(() => new Map((diagram?.participants ?? []).map((p) => [p.id, p.title])), [diagram]);
  const chosen = diagram && step !== null ? diagram.steps[step] : undefined;
  const pickStep = (i) => setParams({ step: i === step ? '' : String(i) }, { replace: true });

  if (routes.length === 0) {
    return (
      <div className="container">
        <div className="pagehead"><div><h1>Flows</h1><p>Follow a request through the code, step by step.</p></div></div>
        <Empty icon={SearchX} title="No server routes found">
          Flows start from a route. This project has none that codeatlas recognises (Express, plain Node, FastAPI and Flask are supported). Maps still show how functions call each other.
          <br /><a className="btn sm" style={{ marginTop: 12 }} href={formatHash('maps')}>Open Maps</a>
        </Empty>
      </div>
    );
  }

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Flows</h1>
          <p>Pick a request on the left to see what happens when it arrives: who sends it, what answers, and what that calls. Click a step to see its code.</p>
        </div>
      </div>

      <div className="flows">
        <nav className="routelist" aria-label="Routes">
          <SearchField label="Find a route" placeholder="Find a route…" value={q} onChange={setQ} />
          <div className="routes">
            {list.length === 0 && <p className="faint small" style={{ padding: 12 }}>No route matches.</p>}
            {list.map((r) => (
              <a key={r.id} className="routeitem" href={formatHash('flows', { route: r.id })} aria-current={r.id === focus ? 'true' : undefined}>
                <span className={`verb v-${verbOf(r.name).toLowerCase()}`}>{verbOf(r.name)}</span>
                <span className="rp" translate="no">{pathOf(r.name)}</span>
                <span className="rf" translate="no">{r.file}{stepCounts.get(r.id) ? ` · ${plural(stepCounts.get(r.id), 'step')}` : ''}</span>
              </a>
            ))}
          </div>
        </nav>

        <div className="stack" style={{ gap: 16, minWidth: 0 }}>
          <section className="box" aria-label="Sequence">
            <div className="box-head">
              <Radio size={14} aria-hidden="true" />
              <h2 translate="no">{route?.name}</h2>
              <span className="grow" />
              {route && <a className="btn sm" href={formatHash('code', { file: route.file, line: route.line })}>Open route code</a>}
            </div>
            {diagram && diagram.steps.length > 0 ? (
              <SvgDiagram svg={svg} label={`What happens on ${route?.name}`} selectedStep={step} onStep={pickStep} />
            ) : (
              <div className="box-empty">Nothing calls this route and it calls nothing the scan could resolve.</div>
            )}
          </section>

          {diagram && diagram.steps.length > 0 && (
            <section className="box" aria-label="Step by step">
              <div className="box-head"><h2>Step by step</h2><span className="faint small">{plural(diagram.steps.length, 'step')}</span></div>
              <ol className="steps">
                {diagram.steps.map((s, i) => (
                  <li key={`${s.from}|${s.to}|${s.label}`}>
                    <button type="button" className="stepbtn" aria-current={i === step ? 'true' : undefined} onClick={() => pickStep(i)}>
                      <span className="n">{i + 1}</span>
                      <span className="t">{narrate(s, titles)}</span>
                      <span className={`tag ${s.kind}`}>{s.kind === 'http' ? 'HTTP' : 'call'}</span>
                    </button>
                    {i === step && s.code && (
                      <div className="stepcode">
                        <div className="stepcode-head">
                          <Path dir={splitPath(s.code.file).dir} name={splitPath(s.code.file).name} />
                          <span className="faint small mono">line {s.code.startLine}</span>
                          <span className="grow" />
                          <a className="btn sm" href={formatHash('code', { file: s.code.file, line: s.code.startLine })}>Open in Code</a>
                        </div>
                        <CodeExcerpt file={s.code.file} start={s.code.startLine} end={Math.min(s.code.endLine, s.code.startLine + 24)} pad={0} severity="nitpick" />
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}

          <div className="callout">
            <Info size={16} aria-hidden="true" />
            <div>
              Built from the calls the scan could tie to a definition. Calls on untyped objects, dynamic calls and anything outside this project are not drawn, never guessed.
              {chosen === undefined && step !== null && <div>That step does not exist for this route.</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
