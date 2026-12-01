import { callMapDiagram, importMapDiagram, listFiles, listFunctions, renderSvg } from '@codeatlas/architecture';
import { Info, SearchX, Waypoints } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { CodeExcerpt } from './code.jsx';
import { SvgDiagram } from './diagram.jsx';
import { formatHash, splitPath } from './logic.js';
import { Empty, Path, SearchField, Segmented } from './ui.jsx';

const MODES = [
  { value: 'calls', label: 'Function calls' },
  { value: 'imports', label: 'File imports' },
];
const WAYS = {
  calls: [
    { value: 'both', label: 'Both ways' },
    { value: 'callees', label: 'What it calls' },
    { value: 'callers', label: 'What calls it' },
  ],
  imports: [
    { value: 'both', label: 'Both ways' },
    { value: 'callees', label: 'What it imports' },
    { value: 'callers', label: 'Imported by' },
  ],
};
const WORDS = {
  calls: { thing: 'function', hint: 'Pick a function to see what it calls and what calls it. Changing a function? Choose "What calls it" to see what could break.' },
  imports: { thing: 'file', hint: 'Pick a file to see what it imports and what imports it. Dashed lines are imports that only run when needed.' },
};

/** Any function or file as a small map of its neighbours: the picture of what depends on what. */
export function MapsPage({ data, params, setParams }) {
  const mode = params.m === 'imports' ? 'imports' : 'calls';
  const way = ['callees', 'callers'].includes(params.d) ? params.d : 'both';
  const [q, setQ] = useState('');

  const items = useMemo(() => (mode === 'calls' ? listFunctions(data.graph, data.index) : listFiles(data.graph, data.index)), [data, mode]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (s ? items.filter((t) => `${t.name} ${t.file}`.toLowerCase().includes(s)) : items).slice(0, 200);
  }, [items, q]);
  const focus = params.t && items.some((t) => t.id === params.t) ? params.t : items[0]?.id;
  const target = items.find((t) => t.id === focus);

  const diagram = useMemo(() => {
    if (!focus) return undefined;
    const make = mode === 'calls' ? callMapDiagram : importMapDiagram;
    return make(data.graph, focus, { direction: way, index: data.index });
  }, [data, mode, focus, way]);
  const svg = useMemo(() => (diagram ? renderSvg(diagram, { theme: 'inherit', title: false }) : ''), [diagram]);
  const selected = params.sel ? data.index.byId.get(params.sel) : undefined;
  const words = WORDS[mode];

  if (items.length === 0) {
    return (
      <div className="container">
        <div className="pagehead"><div><h1>Maps</h1><p>See what depends on what.</p></div></div>
        <Empty icon={SearchX} title={`No ${words.thing}s with links`}>The scan found no {mode === 'calls' ? 'calls between functions' : 'imports between files'} to draw.</Empty>
      </div>
    );
  }

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Maps</h1>
          <p>{words.hint} Click a box for its code; double-click to centre the map on it.</p>
        </div>
      </div>

      <div className="toolbar" style={{ marginBottom: 12, gap: 12 }}>
        <Segmented label="What to map" value={mode} onChange={(m) => setParams({ m, t: '', sel: '', d: '' })} options={MODES} />
        <Segmented label="Direction" value={way} onChange={(d) => setParams({ d: d === 'both' ? '' : d, sel: '' })} options={WAYS[mode]} />
      </div>

      <div className="flows">
        <nav className="routelist" aria-label={`${words.thing}s`}>
          <SearchField label={`Find a ${words.thing}`} placeholder={`Find a ${words.thing}…`} value={q} onChange={setQ} />
          <div className="routes">
            {list.length === 0 && <p className="faint small" style={{ padding: 12 }}>Nothing matches.</p>}
            {list.map((t) => (
              <a key={t.id} className="routeitem" href={formatHash('maps', { m: mode, t: t.id, d: way === 'both' ? '' : way })} aria-current={t.id === focus ? 'true' : undefined}>
                <span className="rp" translate="no">{t.name}</span>
                <span className="rf" translate="no">{mode === 'calls' ? `${t.file} · ` : ''}{t.links} link{t.links === 1 ? '' : 's'}</span>
              </a>
            ))}
          </div>
        </nav>

        <div className="stack" style={{ gap: 16, minWidth: 0 }}>
          <section className="box" aria-label="Map">
            <div className="box-head">
              <Waypoints size={14} aria-hidden="true" />
              <h2 translate="no">{diagram?.title ?? target?.name}</h2>
              <span className="grow" />
              {target && <a className="btn sm" href={formatHash('code', { file: target.file, line: target.line })}>Open code</a>}
            </div>
            {diagram && diagram.nodes.length > 1 ? (
              <SvgDiagram
                svg={svg}
                label={`Map around ${target?.name}`}
                selectedNode={params.sel}
                onNode={(id) => setParams({ sel: id === params.sel ? '' : id }, { replace: true })}
                onOpenNode={(id) => items.some((t) => t.id === id) && setParams({ t: id, sel: '' })}
              />
            ) : (
              <div className="box-empty">Nothing links to or from this {words.thing} in this direction.</div>
            )}
          </section>

          {selected?.loc && (
            <section className="box" aria-label="Selected code">
              <div className="box-head">
                <h2 translate="no">{selected.name}</h2>
                <Path dir={splitPath(selected.loc.file).dir} name={splitPath(selected.loc.file).name} />
                <span className="faint small mono">line {selected.loc.startLine}</span>
                <span className="grow" />
                <a className="btn sm" href={formatHash('code', { file: selected.loc.file, line: selected.loc.startLine })}>Open in Code</a>
              </div>
              <CodeExcerpt file={selected.loc.file} start={selected.loc.startLine} end={Math.min(selected.loc.endLine, selected.loc.startLine + 24)} pad={0} severity="nitpick" />
            </section>
          )}

          <div className="callout">
            <Info size={16} aria-hidden="true" />
            <div>Built from the {mode === 'calls' ? 'calls' : 'imports'} the scan could tie to a definition, up to two steps out. Dynamic calls and anything outside this project are not drawn, never guessed.</div>
          </div>
        </div>
      </div>
    </div>
  );
}
