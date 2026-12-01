import { applyFindings, changeSummary, componentsDiagram, containersDiagram, listRoutes, locate, renderSvg } from '@codeatlas/architecture';
import { ArrowRight, ChevronRight, Database, Globe, MousePointerClick, Radio } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { SvgDiagram } from './diagram.jsx';
import { formatHash, splitPath } from './logic.js';
import { Empty, Path, plural } from './ui.jsx';

const KIND_WORDS = { backend: 'Server', client: 'Client', library: 'Shared code' };
const EXTERNAL_WORDS = { datastore: 'Datastore', broker: 'Message broker', 'external-api': 'External API' };

const describe = (c) =>
  c.kind === 'backend' ? `Answers ${plural(c.routes, 'route')}.` : c.kind === 'client' ? `Sends ${plural(c.endpoints, 'request')} to servers.` : 'Code that other parts of the project import.';

/** Sidebar: what the selected box is, in plain words, with the next place to go. */
function Details({ data, arch, selected, setParams, container }) {
  const open = (path) => setParams({ c: path, sel: '' }, { push: true });
  const routesOf = (path) => listRoutes(data.graph).filter((r) => locate(r.file).container === path);
  const issuesLink = (prefix) => formatHash('issues', { q: `is:open file:${prefix}` });

  if (!selected) {
    return (
      <section>
        <h3>How to read this</h3>
        <ol className="howto">
          <li><MousePointerClick size={15} aria-hidden="true" /><span><b>Click a box</b> to see what it is.</span></li>
          <li><ChevronRight size={15} aria-hidden="true" /><span><b>Double-click</b> to open it and see the parts inside.</span></li>
          <li><Radio size={15} aria-hidden="true" /><span>Open <a href={formatHash('flows')}>Flows</a> to follow one request through the code.</span></li>
        </ol>
        <p className="muted small">Boxes are the parts of the project. Solid arrows are requests over HTTP, dashed arrows are imports. A red badge counts open issues.</p>
      </section>
    );
  }

  if (selected.type === 'container') {
    const c = selected.value;
    const routes = routesOf(c.path);
    const prefix = c.path === '.' ? '' : `${c.path}/`;
    return (
      <>
        <section>
          <h3 translate="no">{c.name}</h3>
          <p className="muted small">{KIND_WORDS[c.kind]}. {describe(c)}</p>
          <dl className="kv">
            <dt>Files</dt><dd>{c.files}</dd>
            <dt>Functions</dt><dd>{c.functions}</dd>
            <dt>Language</dt><dd>{c.languages.join(', ') || '-'}</dd>
            <dt>Open issues</dt><dd>{c.findings ? <a href={issuesLink(prefix)}>{c.findings}</a> : 0}</dd>
          </dl>
          {c.components.length > 1 && <button type="button" className="btn primary sm" onClick={() => open(c.path)}>Open the {c.components.length} parts inside <ArrowRight size={14} aria-hidden="true" /></button>}
        </section>
        {routes.length > 0 && (
          <section>
            <h3>Routes it answers</h3>
            <div className="linklist">
              {routes.slice(0, 8).map((r) => <a key={r.id} href={formatHash('flows', { route: r.id })} translate="no">{r.name}</a>)}
              {routes.length > 8 && <a href={formatHash('flows')}>All {routes.length} routes…</a>}
            </div>
          </section>
        )}
      </>
    );
  }

  if (selected.type === 'component') {
    const k = selected.value;
    const files = data.graph.nodes.filter((n) => n.kind === 'file' && locate(n.name).container === container.path && locate(n.name).component === k.name).map((n) => n.name).sort();
    return (
      <section>
        <h3 translate="no">{k.name === '(root)' ? `${container.name} (top level)` : k.name}</h3>
        <dl className="kv">
          <dt>Files</dt><dd>{k.files}</dd>
          <dt>Functions</dt><dd>{k.functions}</dd>
          <dt>Open issues</dt><dd>{k.findings ? <a href={issuesLink(k.path === '.' ? '' : `${k.path}/`)}>{k.findings}</a> : 0}</dd>
        </dl>
        <div className="linklist">
          {files.slice(0, 10).map((f) => { const { dir, name } = splitPath(f); return <a key={f} href={formatHash('code', { file: f })}><Path dir={dir} name={name} /></a>; })}
          {files.length > 10 && <span className="faint small">and {files.length - 10} more</span>}
        </div>
      </section>
    );
  }

  if (selected.type === 'external') {
    const x = selected.value;
    const users = arch.relations.filter((r) => r.to === x.id).map((r) => arch.containers.find((c) => c.id === r.from)?.name).filter(Boolean);
    return (
      <section>
        <h3 translate="no">{x.name}</h3>
        <p className="muted small">{EXTERNAL_WORDS[x.kind]}. Used by {users.join(', ') || 'this project'}.</p>
        <dl className="kv"><dt>Seen in</dt><dd className="mono small" translate="no">{x.evidence}</dd></dl>
      </section>
    );
  }

  // another container, shown collapsed while looking inside one
  const c = selected.value;
  return (
    <section>
      <h3 translate="no">{c.name}</h3>
      <p className="muted small">{KIND_WORDS[c.kind]}. Outside the part you are looking at.</p>
      <button type="button" className="btn primary sm" onClick={() => open(c.path)}>Open {c.name} <ArrowRight size={14} aria-hidden="true" /></button>
    </section>
  );
}

/** The landing page: how the project fits together, from the whole system down into one part. */
export function SystemPage({ data, triage, params, setParams }) {
  const openFindings = useMemo(() => data.findings.filter((f) => !triage[f.id]), [data, triage]);
  // With a review loaded, the map can show what the change did to it: added, removed and changed parts.
  const reviewArch = data.review?.architecture;
  const showChanges = Boolean(reviewArch) && params.diff === '1';
  const arch = useMemo(() => applyFindings(showChanges ? reviewArch : data.architecture, openFindings), [showChanges, reviewArch, data.architecture, openFindings]);
  const changes = useMemo(() => (showChanges ? changeSummary(arch) : null), [showChanges, arch]);
  const container = params.c ? arch.containers.find((c) => c.path === params.c) : undefined;
  const diagram = useMemo(() => (container ? componentsDiagram(arch, container.id) : containersDiagram(arch)), [arch, container]);
  const svg = useMemo(() => renderSvg(diagram, { theme: 'inherit', title: false }), [diagram]);
  const [actual, setActual] = useState(false);
  const sel = params.sel ?? '';

  const lookup = (id) => {
    const c = arch.containers.find((x) => x.id === id);
    if (c) return { type: container && c.id !== container.id ? 'outside' : 'container', value: c };
    const x = arch.externals.find((e) => e.id === id);
    if (x) return { type: 'external', value: x };
    for (const owner of arch.containers) {
      const k = owner.components.find((comp) => comp.id === id);
      if (k) return { type: 'component', value: k };
    }
    return undefined;
  };
  const selected = sel ? lookup(sel) : undefined;
  const openNode = (id) => {
    const c = arch.containers.find((x) => x.id === id);
    if (c && (!container || c.id !== container.id)) setParams({ c: c.path, sel: '' }, { push: true });
  };

  if (arch.containers.length === 0) {
    return <div className="container"><Empty icon={Globe} title="No code found">This scan found no TypeScript, JavaScript or Python files. Check you started codeatlas in the right folder.</Empty></div>;
  }

  const servers = arch.containers.filter((c) => c.kind === 'backend').length;
  const routeCount = arch.containers.reduce((n, c) => n + c.routes, 0);
  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>{container ? <span translate="no">{container.name}</span> : 'How it fits together'}</h1>
          <p>
            {container
              ? `The ${plural(container.components.length, 'part')} inside ${container.name}, and what each one depends on.`
              : `${plural(arch.containers.length, 'part')}${servers ? `, ${plural(routeCount, 'route')} across ${plural(servers, 'server')}` : ''}${arch.externals.length ? `, and ${plural(arch.externals.length, 'outside system')} it talks to` : ''}. Click a box to see what it is.`}
          </p>
        </div>
        <div className="toolbar">
          <a className="btn" href={formatHash('review')}>Check a change</a>
          <a className="btn primary" href={formatHash('flows')}>See what happens <ArrowRight size={14} aria-hidden="true" /></a>
        </div>
      </div>

      <div className="layout">
        <section className="box" aria-label="Architecture diagram">
          <div className="box-head">
            <nav className="crumbs" aria-label="Where you are">
              {container ? <a href={formatHash('system')}>Whole system</a> : <b>Whole system</b>}
              {container && <><ChevronRight size={13} aria-hidden="true" /><b translate="no">{container.name}</b></>}
            </nav>
            <span className="grow" />
            {reviewArch && (
              <div className="seg" role="group" aria-label="Show changes from the review">
                <button type="button" aria-pressed={!showChanges} onClick={() => setParams({ diff: '' }, { replace: true })}>Now</button>
                <button type="button" aria-pressed={showChanges} onClick={() => setParams({ diff: '1' }, { replace: true })}>Changes</button>
              </div>
            )}
            <div className="seg" role="group" aria-label="Diagram size">
              <button type="button" aria-pressed={!actual} onClick={() => setActual(false)}>Fit</button>
              <button type="button" aria-pressed={actual} onClick={() => setActual(true)}>Full size</button>
            </div>
          </div>
          {changes && (
            <p className="changebar" role="status">
              <span className="chg-add">+ {changes.added} added</span><span className="chg-del">− {changes.removed} removed</span><span className="chg-mod">~ {changes.modified} changed</span>
              <span className="muted"> since {data.review.base}</span>
            </p>
          )}
          <SvgDiagram
            svg={svg} label={container ? `Parts of ${container.name}` : 'Parts of the project and how they connect'} actual={actual}
            selectedNode={sel} onNode={(id) => setParams({ sel: id === sel ? '' : id }, { replace: true })} onOpenNode={openNode}
          />
        </section>
        <aside className="sidebar" aria-label="Details">
          <Details data={data} arch={arch} selected={selected} setParams={setParams} container={container} />
          {!container && arch.externals.some((x) => x.kind !== 'external-api') && (
            <section>
              <h3><Database size={14} aria-hidden="true" /> Data it uses</h3>
              <p className="muted small">{arch.externals.filter((x) => x.kind !== 'external-api').map((x) => x.name).join(', ')}, from the dependencies the project declares.</p>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
