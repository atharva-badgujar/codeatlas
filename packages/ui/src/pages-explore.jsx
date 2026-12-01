import { ArrowRight, ChevronRight, CircleCheck, Code, Copy, Crosshair, FolderOpen, Info, KeyRound, Link2Off, Network, Repeat, SearchX, TriangleAlert, Unplug } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import GraphCanvas from './GraphCanvas.jsx';
import { columnsModel, depsModel } from './graphModels.js';
import { baseName } from './data.js';
import { breadcrumbs, flowGraph, formatHash, moduleGraph, searchItems, sevKey, shortRoot, splitPath } from './logic.js';
import { Empty, Path, Pill, SearchField, Segmented, fmt, plural } from './ui.jsx';

export const KIND_META = {
  'import-cycle': { label: 'Circular imports', hint: 'Files that import each other in a loop.', icon: Repeat },
  'duplicate-code': { label: 'Duplicate code', hint: 'Functions that are copies of each other.', icon: Copy },
  'unused-function': { label: 'Unused functions', hint: 'Code that nothing seems to use.', icon: Unplug },
  'unmatched-endpoint': { label: 'Broken server links', hint: 'Client calls that no route answers.', icon: Link2Off },
  'auth-issue': { label: 'Login and access', hint: 'Weak or missing checks around logging in and who may call a route.', icon: KeyRound },
};

const fit = (text, px) => {
  const max = Math.max(3, Math.floor(px / 6.4));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const PageHead = ({ title, children, actions }) => (
  <div className="page-head toolbar" style={{ alignItems: 'flex-end' }}>
    <div className="grow">
      <h1>{title}</h1>
      {children && <p>{children}</p>}
    </div>
    {actions}
  </div>
);

/* ----------------------------------------------------------------- Folder map */

const DENSITY = [0, 2, 5, 10]; // open issues per 1,000 lines: 0 | <2 | <5 | <10 | 10+
const densityClass = (issues, lines) => {
  if (!issues) return 'd0';
  const d = (1000 * issues) / Math.max(lines, 1);
  return d < DENSITY[1] ? 'd1' : d < DENSITY[2] ? 'd2' : d < DENSITY[3] ? 'd3' : 'd4';
};

/** Folder tree with sizes (lines), file counts and open issues per severity, summed upwards. */
function sizeTree(data, triage) {
  const perFile = new Map(); // file -> ids of open findings that touch it
  const sevOf = new Map();
  for (const f of data.findings) {
    if (triage?.[f.id]) continue;
    sevOf.set(f.id, sevKey(f));
    for (const file of new Set(f.evidence.map((l) => l.file))) perFile.set(file, [...(perFile.get(file) ?? []), f.id]);
  }
  const make = (name, path, kind) => ({ name, path, kind, lines: 0, files: 0, ids: new Set(), children: new Map() });
  const root = make('', '', 'dir');
  for (const n of data.graph.nodes) {
    if (n.kind !== 'file') continue;
    const lines = Number(n.meta?.lines) || 1;
    const ids = perFile.get(n.name) ?? [];
    const add = (node) => {
      node.lines += lines;
      node.files += 1;
      for (const id of ids) node.ids.add(id); // a Set: an issue spanning two files counts once per folder
    };
    const parts = n.name.split('/');
    let cur = root;
    add(root);
    parts.slice(0, -1).forEach((part, i) => {
      if (!cur.children.has(part)) cur.children.set(part, make(part, parts.slice(0, i + 1).join('/'), 'dir'));
      cur = cur.children.get(part);
      add(cur);
    });
    const leaf = make(parts[parts.length - 1], n.name, 'file');
    add(leaf);
    cur.children.set(leaf.name, leaf);
  }
  const finish = (node) => {
    node.issues = { major: 0, minor: 0, nitpick: 0 };
    for (const id of node.ids) node.issues[sevOf.get(id)] += 1;
    node.children.forEach(finish);
  };
  finish(root);
  return root;
}

const total = (i) => i.major + i.minor + i.nitpick;

export function MapPage({ data, triage = {}, params, setParams, go }) {
  const tree = useMemo(() => sizeTree(data, triage), [data, triage]);
  const scope = params.scope ?? '';
  let node = tree;
  for (const part of scope ? scope.split('/') : []) node = node.children.get(part) ?? node;
  const kids = [...node.children.values()].sort((a, b) => b.lines - a.lines);
  const biggest = Math.max(1, ...kids.map((k) => k.lines));
  const open = (k) => (k.kind === 'dir' ? setParams({ scope: k.path }, { push: true }) : go('code', { file: k.path }));
  const crumbs = breadcrumbs(node.path, shortRoot(data.meta.project ?? data.meta.root).split('/').pop());
  // The strip shows every child in proportion; tiny ones are grouped so labels stay readable.
  const shown = kids.filter((k) => k.lines / Math.max(node.lines, 1) >= 0.012);
  const rest = kids.length - shown.length;
  const restLines = kids.slice(shown.length).reduce((a, k) => a + k.lines, 0);

  return (
    <div className="stage scroll">
      <div className="page-head"><p>How the code is split up. Width is lines of code; colour is how many open issues there are per 1,000 lines. Click a folder to go inside, a file to read it.</p></div>
      <div className="toolbar">
        <nav className="crumbs" aria-label="Folder path">
          {crumbs.map((c, i) => (
            <React.Fragment key={c.path}>
              {i > 0 && <ChevronRight size={14} aria-hidden="true" />}
              <button type="button" aria-current={i === crumbs.length - 1 ? 'page' : undefined} onClick={() => setParams({ scope: c.path }, { push: true })}>{c.label}</button>
            </React.Fragment>
          ))}
        </nav>
        <span className="grow" />
        <span className="faint small mono">{fmt(node.lines)} lines · {plural(node.files, 'file')} · {plural(total(node.issues), 'open issue')}</span>
      </div>

      <div className="strip" role="list" aria-label={`Parts of ${node.path || 'the project'} by size`}>
        {shown.map((k) => (
          <button type="button" role="listitem" key={k.path} className={`strip-cell ${densityClass(total(k.issues), k.lines)}`} style={{ flexGrow: k.lines }} onClick={() => open(k)}
            title={`${k.path}${k.kind === 'dir' ? '/' : ''}\n${fmt(k.lines)} lines · ${plural(total(k.issues), 'open issue')}`}>
            <span className="nm">{k.name}{k.kind === 'dir' ? '/' : ''}</span>
            <span className="sz">{Math.round((100 * k.lines) / Math.max(node.lines, 1))}%</span>
          </button>
        ))}
        {rest > 0 && <span role="listitem" className="strip-cell rest" style={{ flexGrow: Math.max(restLines, node.lines * 0.04) }} title={`${rest} smaller items`}><span className="nm">+{rest}</span></span>}
      </div>
      <div className="legend density-legend" aria-label="Colour key">
        <span>Open issues per 1,000 lines:</span>
        {[['d0', 'none'], ['d1', 'under 2'], ['d2', '2–5'], ['d3', '5–10'], ['d4', '10 or more']].map(([c, l]) => <span key={c}><i className={c} />{l}</span>)}
      </div>

      <section className="box">
        <table className="table">
          <thead><tr><th scope="col">Name</th><th scope="col" style={{ width: '30%' }}>Size</th><th scope="col" className="n">Lines</th><th scope="col" className="n">Files</th><th scope="col">Open issues</th><th scope="col" className="n">Per 1k lines</th></tr></thead>
          <tbody>
            {kids.map((k) => {
              const n = total(k.issues);
              return (
                <tr key={k.path} className="click" onClick={() => open(k)}>
                  <td>
                    <button type="button" className="link mono" onClick={(e) => { e.stopPropagation(); open(k); }}>
                      {k.kind === 'dir' ? <FolderOpen size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} /> : <Code size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />}
                      {k.name}{k.kind === 'dir' ? '/' : ''}
                    </button>
                  </td>
                  <td><div className="sizebar"><i className={densityClass(n, k.lines)} style={{ width: `${Math.max(1, (100 * k.lines) / biggest)}%` }} /></div></td>
                  <td className="n">{fmt(k.lines)}</td>
                  <td className="n">{k.kind === 'dir' ? fmt(k.files) : ''}</td>
                  <td>
                    <span className="sevcounts">
                      {['major', 'minor', 'nitpick'].map((s) => k.issues[s] > 0 && <span key={s} title={`${k.issues[s]} ${s}`}><i className={`sq ${s}`} />{k.issues[s]}</span>)}
                      {n === 0 && <span className="faint">–</span>}
                    </span>
                  </td>
                  <td className="n">{n ? ((1000 * n) / Math.max(k.lines, 1)).toFixed(1) : '–'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

/* --------------------------------------------------------------- Inspector */

/** Floating details card for the selected node, with the actions that make sense for it. */
function Inspector({ title, kindLabel, meta, stats, actions, lists, onClose }) {
  return (
    <aside className="inspector" aria-label={`Details for ${title}`}>
      <header>
        <div style={{ minWidth: 0 }}>
          <div className="faint small">{kindLabel}</div>
          <h3 translate="no">{title}</h3>
          {meta && <div className="mono faint" style={{ marginTop: 2, wordBreak: 'break-all' }}>{meta}</div>}
        </div>
        <button type="button" className="btn quiet icon sm" onClick={onClose} aria-label="Close details">×</button>
      </header>
      {stats && (
        <div className="stats">
          {stats.map(([label, v]) => (
            <div key={label}><b>{v}</b><span className="muted small">{label}</span></div>
          ))}
        </div>
      )}
      {actions && <div className="actions">{actions}</div>}
      {lists?.map(([heading, rows]) =>
        rows.length ? (
          <div className="links" key={heading}>
            <h4>{heading}</h4>
            {rows.map((r) => (
              <button type="button" key={r.id} onClick={r.onClick}>
                <span className="t" translate="no">{r.label}</span>
                {r.count > 1 && <span className="badge">{r.count}</span>}
              </button>
            ))}
          </div>
        ) : null,
      )}
    </aside>
  );
}

/* --------------------------------------------------------------- Dependencies */

export function DepsPage({ data, params, setParams, openLoc }) {
  const scope = params.scope ?? '';
  const onlyCycles = params.cycles === '1';
  const sel = params.sel || null;
  const q = params.q ?? '';
  const mg = useMemo(() => moduleGraph(data, scope, { onlyCycles }), [data, scope, onlyCycles]);
  const byId = useMemo(() => new Map(mg.nodes.map((n) => [n.id, n])), [mg]);

  const matchIds = useMemo(() => {
    if (!q) return null;
    const needle = q.toLowerCase();
    return new Set(mg.nodes.filter((n) => n.path.toLowerCase().includes(needle)).map((n) => n.id));
  }, [mg, q]);

  const model = useMemo(() => depsModel(data, mg), [data, mg]);

  const node = sel ? byId.get(sel) : null;
  const open = (n) => {
    if (!n) return;
    if (n.kind === 'dir' || (n.kind === 'outside' && data.graph.nodes.some((f) => f.kind === 'file' && f.name.startsWith(`${n.path}/`)))) setParams({ scope: n.path, sel: '', q: '' }, { push: true });
    else if (n.kind === 'file' || n.kind === 'outside') openLoc({ file: n.path });
  };
  const rows = (dir) =>
    mg.links
      .filter((l) => (dir === 'out' ? l.from === sel : l.to === sel))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6)
      .map((l) => {
        const other = byId.get(dir === 'out' ? l.to : l.from);
        return { id: `${l.from}${l.to}`, label: other?.label ?? '', count: l.count, onClick: () => setParams({ sel: other?.id }, { replace: true }) };
      });

  const crumbs = breadcrumbs(scope, shortRoot(data.meta.root).split('/').pop());
  return (
    <div className="stage">
      <PageHead title="Dependencies">
        Folders first. An arrow points from the code that imports to the code it imports; its number is how many imports it stands for. Hover to trace one folder’s links, select it for details, double-click to open it.
      </PageHead>
      <div className="toolbar">
        <nav className="crumbs" aria-label="Folder path">
          {crumbs.map((c, i) => (
            <React.Fragment key={c.path}>
              {i > 0 && <ChevronRight size={14} aria-hidden="true" />}
              <button type="button" aria-current={i === crumbs.length - 1 ? 'page' : undefined} onClick={() => setParams({ scope: c.path, sel: '', q: '' }, { push: true })}>{c.label}</button>
            </React.Fragment>
          ))}
        </nav>
        <span className="grow" />
        <div style={{ width: 230 }}>
          <SearchField label="Find a folder or file" placeholder="Find in this view…" value={q} onChange={(v) => setParams({ q: v }, { replace: true })}
            onKeyDown={(e) => { if (e.key === 'Enter' && matchIds?.size) setParams({ sel: [...matchIds][0] }, { replace: true }); }} />
        </div>
        <Segmented label="Which imports" value={onlyCycles ? 'cycles' : 'all'} onChange={(v) => setParams({ cycles: v === 'cycles' ? '1' : '', sel: '' }, { replace: true })}
          options={[{ value: 'all', label: 'All imports' }, { value: 'cycles', label: 'Circular only' }]} />
      </div>
      {mg.nodes.length === 0 ? (
        <div className="canvas"><div className="canvas-empty"><Empty icon={onlyCycles ? CircleCheck : SearchX} title={onlyCycles ? 'No circular imports here' : 'Nothing to show'}>{onlyCycles ? 'No files in this folder import each other in a loop.' : 'This folder has no scanned files.'}</Empty></div></div>
      ) : (
        <GraphCanvas
          {...model} selectedId={node?.id} matchIds={matchIds} minInitialZoom={0.8} insetRight={node ? 350 : 0}
          onSelect={(id) => setParams({ sel: id ?? '' }, { replace: true })} onOpen={(id) => open(byId.get(id))}
          label={`Import graph of ${scope || 'the repository'}: ${plural(mg.nodes.length, 'item')} and ${plural(mg.links.length, 'link')}`}
          legend={[
            { label: 'Folder', color: '--k-dir' }, { label: 'File', color: '--k-file' },
            { label: 'Imports (selected)', line: 'out' }, { label: 'Imported by (selected)', line: 'in' },
            { label: 'Loaded on demand', line: 'dashed' }, { label: 'Only used inside functions', line: 'dotted' }, { label: 'Circular', line: 'bad' },
          ]}
        >
          {node && (
            <Inspector
              title={node.kind === 'outside' ? node.label : node.label}
              kindLabel={{ dir: 'Folder', file: 'File', outside: 'Outside this folder', more: 'Smaller items' }[node.kind]}
              meta={node.kind !== 'more' ? node.path : undefined}
              stats={node.kind === 'outside' || node.kind === 'more' ? undefined : [['files', node.kind === 'dir' ? fmt(node.files) : 1], ['findings', fmt(node.findings)]]}
              onClose={() => setParams({ sel: '' }, { replace: true })}
              actions={node.kind === 'more' ? null : (
                <button type="button" className="btn primary sm" onClick={() => open(node)}>
                  {node.kind === 'file' ? <><Code size={14} aria-hidden="true" /> View code</> : <><FolderOpen size={14} aria-hidden="true" /> {node.kind === 'outside' ? 'Go there' : 'Open folder'}</>}
                </button>
              )}
              lists={[['Imports', rows('out')], ['Imported by', rows('in')]]}
            />
          )}
        </GraphCanvas>
      )}
      {mg.nodes.length > 0 && !model.hasLinks && (
        <div className="callout"><Info size={18} aria-hidden="true" /><span>Nothing in this view imports anything else in it, so there are no arrows to draw. {scope ? 'Open a folder to look inside it.' : 'These folders are separate programs. Open one to see how its files connect.'}</span></div>
      )}
      {mg.hidden > 0 && <p className="faint small">{plural(mg.hidden, 'smaller item')} grouped into “+{mg.hidden} more” to keep this readable. Open a sub-folder to see them.</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ Pickers */

function Picker({ items, query, setQuery, selected, onPick, heading, placeholder }) {
  return (
    <div className="picker">
      <SearchField label={placeholder} placeholder={placeholder} value={query} onChange={setQuery} />
      <div className="picker-list" role="listbox" aria-label={heading}>
        <div className="hd">{query ? `${plural(items.length, 'match', 'matches')}` : heading}</div>
        {items.length === 0 && <p className="muted small" style={{ padding: '8px 10px' }}>Nothing matches “{query}”.</p>}
        {items.map((n) => {
          const [method, ...rest] = n.label.split(' ');
          const isHttp = n.type === 'route' || n.type === 'endpoint';
          return (
            <button type="button" role="option" key={n.id} className="item" aria-selected={n.id === selected} onClick={() => onPick(n.id)} title={`${n.label}${n.sub ? ` — ${n.sub}` : ''}`}>
              {isHttp ? <span className={`method ${method}`}>{method}</span> : <span className={`dot ${n.type}`} />}
              <span className="t" translate="no">{isHttp ? rest.join(' ') : n.label}</span>
              {n.sub && !isHttp && <span className="s">{baseName(n.sub)}</span>}
              {isHttp && n.linked !== undefined && <span className="dot" style={{ background: n.linked ? 'var(--good)' : 'var(--line-strong)' }} title={n.linked ? 'Connected' : 'Not connected'} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const degreeOf = (data, id) => (data.out.get(id)?.length ?? 0) + (data.inn.get(id)?.length ?? 0);

/* ----------------------------------------------------------------- Call graph */

export function CallsPage({ data, params, setParams, openLoc }) {
  const [q, setQ] = useState('');
  const depth = Number(params.depth ?? 1);
  const direction = params.dir ?? 'both';
  const unknown = params.unknown === '1';
  const cap = Number(params.cap ?? 10);
  const top = useMemo(
    () =>
      data.searchIndex.filter((i) => i.type === 'function').map((i) => ({ ...i, d: degreeOf(data, i.id) })).sort((a, b) => b.d - a.d || (a.label < b.label ? -1 : 1)).slice(0, 40),
    [data],
  );
  const focus = params.focus || top[0]?.id || null;
  const sel = params.sel || null;
  const items = useMemo(() => (q ? searchItems(data.searchIndex.filter((i) => i.type === 'function' || i.type === 'route'), q, 40) : top), [data, q, top]);

  const flow = useMemo(
    () => (focus ? flowGraph(data, focus, { forward: direction === 'callers' ? 0 : depth, backward: direction === 'callees' ? 0 : depth, perColumn: cap, httpLinks: false, unknown }) : null),
    [data, focus, depth, direction, unknown, cap],
  );
  const model = useMemo(() => (flow ? columnsModel(data, flow, 'calls') : null), [data, flow]);

  const shownNode = data.byId.get(sel ?? focus);
  const degree = (id, dir) =>
    (dir === 'in' ? data.inn : data.out).get(id)?.filter((e) => ['calls', 'references', 'handles'].includes(e.kind) && data.byId.get(dir === 'in' ? e.from : e.to)?.kind !== 'unknown').length ?? 0;
  const recentre = (id) => setParams({ focus: id, sel: '' }, { replace: true });

  return (
    <div className="stage">
      <PageHead title="Call graph">
        Who calls a function (left), and what it calls (right). Start with one hop. Hover a card to trace its links, select it for details, double-click to make it the centre.
      </PageHead>
      <div className="split">
        <Picker items={items} query={q} setQuery={setQ} selected={focus} onPick={recentre} heading="Most connected functions" placeholder="Find a function…" />
        <div className="grow">
          <div className="toolbar">
            <Segmented label="How many hops" value={String(depth)} onChange={(v) => setParams({ depth: v, sel: '' }, { replace: true })} options={[{ value: '1', label: '1 hop' }, { value: '2', label: '2 hops' }, { value: '3', label: '3 hops' }]} />
            <Segmented label="Direction" value={direction} onChange={(v) => setParams({ dir: v, sel: '' }, { replace: true })} options={[{ value: 'both', label: 'Both' }, { value: 'callers', label: 'Callers' }, { value: 'callees', label: 'Calls' }]} />
            <label className="check"><input type="checkbox" checked={unknown} onChange={(e) => setParams({ unknown: e.target.checked ? '1' : '' }, { replace: true })} /> Show unresolved calls</label>
          </div>
          {!focus ? (
            <div className="canvas"><div className="canvas-empty"><Empty icon={SearchX} title="No functions found">The scan did not find any functions.</Empty></div></div>
          ) : (
            <GraphCanvas
              {...model} focusId={focus} selectedId={sel} minInitialZoom={0.8} insetRight={sel ? 350 : 0}
              onSelect={(id) => (id?.startsWith('more:') ? setParams({ cap: String(cap + 25), sel: '' }, { replace: true }) : setParams({ sel: id ?? '' }, { replace: true }))} onOpen={(id) => !id.startsWith('more:') && recentre(id)}
              label={`Call graph around ${data.byId.get(focus)?.name}`}
              legend={[{ label: 'Function', color: '--k-fn' }, { label: 'Route', color: '--g-route' }, { label: 'Calls (selected)', line: 'out' }, { label: 'Called by (selected)', line: 'in' }, { label: 'Uncertain link', line: 'dashed' }]}
            >
              {shownNode && sel && (
                <Inspector
                  title={shownNode.name} kindLabel={shownNode.kind === 'route' ? 'Route' : 'Function'} meta={shownNode.loc ? `${shownNode.loc.file}:${shownNode.loc.startLine}` : undefined}
                  stats={[['callers', fmt(degree(shownNode.id, 'in'))], ['calls', fmt(degree(shownNode.id, 'out'))]]}
                  onClose={() => setParams({ sel: '' }, { replace: true })}
                  actions={<>
                    {shownNode.loc && <button type="button" className="btn primary sm" onClick={() => openLoc(shownNode.loc)}><Code size={14} aria-hidden="true" /> View code</button>}
                    {shownNode.id !== focus && <button type="button" className="btn sm" onClick={() => recentre(shownNode.id)}><Crosshair size={14} aria-hidden="true" /> Centre here</button>}
                  </>}
                />
              )}
            </GraphCanvas>
          )}
          {flow?.hiddenNodes > 0 && <p className="faint small">{plural(flow.hiddenNodes, 'more connected item')} hidden to keep columns short. Click a “+N more” card to show more, or use fewer hops.</p>}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- Request flow */

export function FlowPage({ data, params, setParams, openLoc }) {
  const [q, setQ] = useState('');
  const linkedFrom = useMemo(() => new Set(data.graph.edges.filter((e) => e.kind === 'http-calls' && e.to.startsWith('route:')).map((e) => e.from)), [data]);
  const linkedTo = useMemo(() => new Set(data.graph.edges.filter((e) => e.kind === 'http-calls' && e.to.startsWith('route:')).map((e) => e.to)), [data]);
  const all = useMemo(
    () => data.searchIndex.filter((i) => i.type === 'route' || i.type === 'endpoint').map((i) => ({ ...i, linked: i.type === 'route' ? linkedTo.has(i.id) : linkedFrom.has(i.id) })),
    [data, linkedFrom, linkedTo],
  );
  const items = useMemo(() => (q ? searchItems(all, q, 60).map((i) => all.find((a) => a.id === i.id)) : [...all].sort((a, b) => Number(b.linked) - Number(a.linked) || (a.label < b.label ? -1 : 1)).slice(0, 80)), [all, q]);
  const focus = params.focus || items[0]?.id || null;
  const sel = params.sel || null;
  const cap = Number(params.cap ?? 12);
  const flow = useMemo(() => (focus ? flowGraph(data, focus, { perColumn: cap }) : null), [data, focus, cap]);

  const model = useMemo(() => (flow ? columnsModel(data, flow, 'flow') : null), [data, flow]);
  const node = sel ? data.byId.get(sel) : null;
  const start = focus ? data.byId.get(focus) : null;

  return (
    <div className="stage">
      <PageHead title="Request flow">
        Follow one request from the code that sends it to the code that answers it. It reads left to right: callers, client call, route, handler, then everything the handler calls.
      </PageHead>
      <div className="split">
        <Picker items={items} query={q} setQuery={setQ} selected={focus} onPick={(id) => setParams({ focus: id, sel: '' }, { replace: true })} heading="Routes and client calls" placeholder="Find a route or URL…" />
        <div className="grow">
          {start?.kind === 'endpoint' && !linkedFrom.has(start.id) && (
            <div className="callout"><Info size={18} aria-hidden="true" /><span>No server route in the scanned code answers this client call, so the flow stops here.</span></div>
          )}
          {!focus ? (
            <div className="canvas"><div className="canvas-empty"><Empty icon={Network} title="No routes or client calls found">This project has no recognised HTTP routes. Express, FastAPI, Flask and plain Node servers are supported.</Empty></div></div>
          ) : (
            <GraphCanvas
              {...model} focusId={focus} selectedId={sel} minInitialZoom={0.8} insetRight={sel ? 350 : 0}
              onSelect={(id) => (id?.startsWith('more:') ? setParams({ cap: String(cap + 25), sel: '' }, { replace: true }) : setParams({ sel: id ?? '' }, { replace: true }))}
              label={`Request flow around ${start?.name}`}
              legend={[{ label: 'Client call', color: '--g-client' }, { label: 'Route', color: '--g-route' }, { label: 'Function', color: '--k-fn' }, { label: 'Followed (selected)', line: 'out' }, { label: 'Weaker match', line: 'dashed' }]}
            >
              {node && (
                <Inspector
                  title={node.name} kindLabel={{ route: 'Route', endpoint: 'Client call', function: 'Function' }[node.kind] ?? node.kind}
                  meta={node.loc ? `${node.loc.file}:${node.loc.startLine}` : undefined}
                  onClose={() => setParams({ sel: '' }, { replace: true })}
                  actions={<>
                    {node.loc && <button type="button" className="btn primary sm" onClick={() => openLoc(node.loc)}><Code size={14} aria-hidden="true" /> View code</button>}
                    {(node.kind === 'route' || node.kind === 'endpoint') && node.id !== focus && <button type="button" className="btn sm" onClick={() => setParams({ focus: node.id, sel: '' }, { replace: true })}><Crosshair size={14} aria-hidden="true" /> Follow this</button>}
                  </>}
                />
              )}
            </GraphCanvas>
          )}
          {flow && (flow.hiddenNodes > 0 || flow.crossLinks > 0) && (
            <p className="faint small">
              {flow.hiddenNodes > 0 && `${plural(flow.hiddenNodes, 'item')} hidden to keep columns short (click “+N more”). `}
              {flow.crossLinks > 0 && `${plural(flow.crossLinks, 'link')} between non-adjacent columns not drawn.`}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
