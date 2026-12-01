import { renderSvg } from '@codeatlas/architecture';
import { Activity, Boxes, Database, Flame, GitBranch, Info, SearchX } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { apiFlowchart } from './api.js';
import { SvgDiagram } from './diagram.jsx';
import { formatHash, searchItems, splitPath } from './logic.js';
import { Empty, Path, SearchField, Segmented, fmt, plural } from './ui.jsx';

const TABS = [
  { value: 'areas', label: 'Areas' },
  { value: 'data', label: 'Data' },
  { value: 'hotspots', label: 'Hotspots' },
  { value: 'flowchart', label: 'Flowchart' },
  { value: 'agent', label: 'Agent activity' },
];

const codeLink = (file, line) => formatHash('code', { file, ...(line ? { line } : {}) });

/** Areas: files that work together, clustered by calls, imports and data (Louvain, computed by the server). */
function Areas({ data, params, setParams }) {
  const list = data.insights?.areas ?? [];
  const open = list.find((a) => a.id === params.a);
  if (!list.length) return <Empty icon={Boxes} title="No areas yet">Areas appear once the project has a few linked files.</Empty>;
  const fnsIn = (f) => data.graph.nodes.filter((n) => n.kind === 'function' && n.loc?.file === f);
  return (
    <div className="layout">
      <section className="box" aria-label="Areas">
        <div className="box-head"><Boxes size={14} aria-hidden="true" /><h2>{plural(list.length, 'area')}</h2></div>
        <table className="table">
          <thead><tr><th>Area</th><th>Files</th><th>Functions</th><th>Main files</th></tr></thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id} aria-selected={a.id === params.a}>
                <td><button type="button" className="linklike" onClick={() => setParams({ a: a.id === params.a ? '' : a.id }, { push: true })}>{a.label}</button></td>
                <td>{a.files.length}</td><td>{a.functions}</td>
                <td className="small mono">{a.top.slice(0, 2).map((f) => <div key={f}>{f}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <aside className="sidebar" aria-label="Area files">
        {open ? (
          <section>
            <h3>{open.label}</h3>
            <ul className="plain">
              {open.files.map((f) => {
                const fns = fnsIn(f);
                const cx = fns.reduce((s, n) => s + (n.meta?.complexity ?? 1), 0);
                return <li key={f}><a href={codeLink(f)}><Path {...splitPath(f)} /></a> <span className="faint small">{plural(fns.length, 'function')}, complexity {cx}</span></li>;
              })}
            </ul>
          </section>
        ) : <section><h3>How these are made</h3><p className="muted small">Files that call, import or share data with each other are grouped by community detection (Louvain), starting from their folders. Pick an area to see its files.</p></section>}
      </aside>
    </div>
  );
}

/** Data: every table or collection and the code that reads, writes or deletes it, straight from the scanned graph. */
function Data({ data, params, setParams }) {
  const rows = useMemo(() => {
    const byId = new Map(data.graph.nodes.map((n) => [n.id, n]));
    return data.graph.nodes.filter((n) => n.kind === 'entity').map((e) => {
      const uses = data.graph.edges.filter((x) => x.kind === 'data' && x.to === e.id).map((x) => ({ op: x.label ?? 'read', from: byId.get(x.from), at: x.evidence, unsure: x.confidence === 'heuristic' })).filter((u) => u.from);
      return { e, uses };
    }).sort((a, b) => b.uses.length - a.uses.length || (a.e.name < b.e.name ? -1 : 1));
  }, [data.graph]);
  if (!rows.length) return <Empty icon={Database} title="No data access found">Recognised: Prisma, Mongoose, Sequelize, TypeORM, Knex and SQL strings (TypeScript and JavaScript); Django, SQLAlchemy, PyMongo and SQL strings (Python).</Empty>;
  const pick = rows.find((r) => r.e.id === params.e) ?? rows[0];
  const count = (r, op) => new Set(r.uses.filter((u) => u.op === op).map((u) => u.from.id)).size;
  return (
    <div className="layout">
      <section className="box" aria-label="Tables and collections">
        <div className="box-head"><Database size={14} aria-hidden="true" /><h2>{plural(rows.length, 'table or collection', 'tables and collections')}</h2></div>
        <table className="table">
          <thead><tr><th>Name</th><th>Store</th><th>Read by</th><th>Written by</th><th>Deleted by</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.e.id} aria-selected={r === pick}>
                <td><button type="button" className="linklike mono" onClick={() => setParams({ e: r.e.id }, { push: true })}>{r.e.name}</button>{r.uses.some((u) => u.unsure) && <span className="faint small"> (name built at run time)</span>}</td>
                <td className="small">{r.e.meta?.store}</td><td>{count(r, 'read')}</td><td>{count(r, 'write')}</td><td>{count(r, 'delete')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <aside className="sidebar" aria-label="Code that touches it">
        <section>
          <h3 className="mono">{pick.e.name}</h3>
          {['write', 'delete', 'read'].map((op) => {
            const list = pick.uses.filter((u) => u.op === op);
            return list.length ? (
              <div key={op}>
                <p className="small faint">{op === 'read' ? 'Read by' : op === 'write' ? 'Written by' : 'Deleted by'}</p>
                <ul className="plain">{list.map((u, i) => <li key={i}><a href={codeLink(u.at?.file ?? u.from.loc?.file, u.at?.startLine)}>{u.from.kind === 'file' ? 'module level' : u.from.name}</a> <span className="faint small mono">{(u.at?.file ?? u.from.loc?.file)}:{u.at?.startLine ?? u.from.loc?.startLine}</span></li>)}</ul>
              </div>
            ) : null;
          })}
        </section>
      </aside>
    </div>
  );
}

/** Hotspots: complicated code that changes often, with coverage when imported. */
function Hotspots({ data }) {
  const ins = data.insights;
  const rows = useMemo(() => {
    const per = new Map();
    for (const n of data.graph.nodes) {
      if (n.kind !== 'function' || !n.loc) continue;
      const x = per.get(n.loc.file) ?? { file: n.loc.file, complexity: 0, worst: null };
      x.complexity += n.meta?.complexity ?? 1;
      if (!x.worst || (n.meta?.complexity ?? 1) > (x.worst.meta?.complexity ?? 1)) x.worst = n;
      per.set(n.loc.file, x);
    }
    const list = [...per.values()];
    const pctl = (vals) => { const s = [...vals].sort((a, b) => a - b); return (v) => (s.length <= 1 ? 1 : s.filter((x) => x <= v).length / s.length); };
    const cp = pctl(list.map((r) => r.complexity));
    const churn = (f) => ins?.files[f]?.churn ?? 0;
    const hp = pctl(list.map((r) => churn(r.file)));
    return list.map((r) => {
      const cov = ins?.files[r.file]?.coverage;
      const untested = cov === undefined ? 1 : 0.25 + 0.75 * (1 - cov);
      return { ...r, churn: churn(r.file), fixes: ins?.files[r.file]?.fixes ?? 0, coverage: cov, risk: (ins?.history ? cp(r.complexity) * hp(churn(r.file)) : cp(r.complexity)) * untested };
    }).sort((a, b) => b.risk - a.risk || (a.file < b.file ? -1 : 1)).slice(0, 40);
  }, [data.graph, ins]);
  return (
    <section className="box" aria-label="Hotspots">
      <div className="box-head"><Flame size={14} aria-hidden="true" /><h2>Hotspots</h2><span className="grow" /><span className="faint small">{ins?.history ? `git history: ${fmt(ins.history.commits)} commits` : 'no git history: complexity only'}{ins?.coverage ? ` · coverage imported ${new Date(ins.coverage.importedAt).toLocaleDateString()}` : ''}</span></div>
      <table className="table">
        <thead><tr><th>File</th><th>Risk</th><th>Complexity</th><th>Churn</th><th>Fixes</th><th>Ran</th><th>Most complex function</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.file}>
              <td><a href={codeLink(r.file)}><Path {...splitPath(r.file)} /></a></td>
              <td><span className="riskbar" aria-hidden="true"><i style={{ width: `${Math.round(r.risk * 100)}%` }} /></span> {r.risk.toFixed(2)}</td>
              <td>{r.complexity}</td><td>{ins?.history ? fmt(r.churn) : '—'}</td><td>{r.fixes || ''}</td>
              <td>{r.coverage === undefined ? '—' : `${Math.round(r.coverage * 100)}%`}</td>
              <td className="small">{r.worst && <a href={formatHash('insights', { t: 'flowchart', f: r.worst.id })}>{r.worst.name} ({r.worst.meta?.complexity ?? 1})</a>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="callout"><Info size={16} aria-hidden="true" /><div>Risk = complexity percentile × recent-change percentile from git (Tornhill's hotspots), raised where coverage shows the code never ran. A list of places to be careful, not a verdict.</div></div>
    </section>
  );
}

/** Flowchart: a function's control flow, drawn from its code (computed by the server, not available in shared files). */
function Flowchart({ data, params, setParams }) {
  const [q, setQ] = useState('');
  const fns = useMemo(() => data.graph.nodes.filter((n) => n.kind === 'function' && n.loc).sort((a, b) => (b.meta?.complexity ?? 1) - (a.meta?.complexity ?? 1)), [data.graph]);
  const id = params.f ?? fns[0]?.id;
  const fn = fns.find((n) => n.id === id);
  const [state, setState] = useState({ status: 'idle' });
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    setState({ status: 'loading' });
    apiFlowchart(id).then((d) => live && setState(d ? { status: 'ok', d } : { status: 'none' })).catch((e) => live && setState({ status: 'error', message: e.message }));
    return () => { live = false; };
  }, [id]);
  const svg = useMemo(() => (state.status === 'ok' ? renderSvg(state.d, { theme: 'inherit', title: false }) : ''), [state]);
  const hits = q ? searchItems(fns.map((n) => ({ id: n.id, label: n.name, sub: n.loc.file })), q, 12) : fns.slice(0, 12).map((n) => ({ id: n.id, label: n.name, sub: n.loc.file }));
  return (
    <div className="layout">
      <section className="box" aria-label="Flowchart">
        <div className="box-head"><GitBranch size={14} aria-hidden="true" /><h2 translate="no">{fn?.name ?? 'Pick a function'}</h2><span className="grow" />{fn && <a className="btn sm" href={codeLink(fn.loc.file, fn.loc.startLine)}>Open code</a>}</div>
        {state.status === 'ok' && <SvgDiagram svg={svg} label={`Control flow of ${fn?.name}`} />}
        {state.status === 'loading' && <div className="box-empty">Drawing…</div>}
        {state.status === 'none' && <div className="box-empty">This function could not be charted.</div>}
        {state.status === 'error' && <div className="box-empty">{state.message}</div>}
      </section>
      <aside className="sidebar" aria-label="Functions">
        <section>
          <SearchField value={q} onChange={setQ} placeholder="Find a function" label="Find a function" />
          <ul className="plain">{hits.map((h) => <li key={h.id}><button type="button" className="linklike" aria-current={h.id === id ? 'true' : undefined} onClick={() => setParams({ f: h.id }, { push: true })}>{h.label}</button> <span className="faint small mono">{h.sub}</span></li>)}</ul>
          <p className="muted small">Most complex first. Diamonds are decisions, rounded red ends are returns and throws.</p>
        </section>
      </aside>
    </div>
  );
}

/** Agent activity: what an AI agent asked codeatlas in this project, and what it cost against reading the files. */
function Agent({ data }) {
  const log = data.insights?.agentLog ?? [];
  if (!log.length) return <Empty icon={Activity} title="No agent activity yet">When an agent connected through MCP asks codeatlas something about this project, each answer is listed here with its token cost.</Empty>;
  const tokens = log.reduce((s, x) => s + x.tokens, 0);
  const naive = log.reduce((s, x) => s + x.naive, 0);
  const files = new Map();
  for (const x of log) for (const f of x.files ?? []) files.set(f, (files.get(f) ?? 0) + 1);
  return (
    <div className="layout">
      <section className="box" aria-label="Agent questions">
        <div className="box-head"><Activity size={14} aria-hidden="true" /><h2>{plural(log.length, 'answer')} · ~{fmt(tokens)} tokens, against ~{fmt(naive)} to read the files whole</h2></div>
        <table className="table">
          <thead><tr><th>When</th><th>Question</th><th>Tokens</th><th>Files it draws on</th></tr></thead>
          <tbody>{[...log].reverse().slice(0, 200).map((x, i) => <tr key={i}><td className="small faint">{new Date(x.at).toLocaleTimeString()}</td><td className="mono small">{x.tool}</td><td>{fmt(x.tokens)}</td><td className="small">{(x.files ?? []).length}</td></tr>)}</tbody>
        </table>
      </section>
      <aside className="sidebar" aria-label="Most looked-at files">
        <section>
          <h3>Most looked-at files</h3>
          <ul className="plain">{[...files].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([f, n]) => <li key={f}><a href={codeLink(f)}><Path {...splitPath(f)} /></a> <span className="faint small">{n}×</span></li>)}</ul>
          <p className="muted small">Token counts are estimates (about 3.6 characters per token).</p>
        </section>
      </aside>
    </div>
  );
}

/** Insights: the engine's deeper reports (areas, data, hotspots, flowcharts, agent activity), the same ones agents get. */
export function InsightsPage(props) {
  const tab = TABS.some((t) => t.value === props.params.t) ? props.params.t : 'areas';
  if (!props.data.insights && tab !== 'data') {
    return <div className="container"><Empty icon={SearchX} title="Insights are not available">This viewer could not load them. Reopen it with a current codeatlas.</Empty></div>;
  }
  return (
    <div className="container">
      <div className="pagehead">
        <div><h1>Insights</h1><p>Areas of code that work together, the data each part touches, where risk concentrates, how a function flows, and what an AI agent looked at.</p></div>
      </div>
      <div style={{ marginBottom: 16 }}><Segmented label="Insight" value={tab} onChange={(t) => props.setParams({ t }, { push: true })} options={TABS} /></div>
      {tab === 'areas' && <Areas {...props} />}
      {tab === 'data' && <Data {...props} />}
      {tab === 'hotspots' && <Hotspots {...props} />}
      {tab === 'flowchart' && <Flowchart {...props} />}
      {tab === 'agent' && <Agent {...props} />}
    </div>
  );
}
