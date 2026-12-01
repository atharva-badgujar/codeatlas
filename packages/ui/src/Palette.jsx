import { CornerDownLeft, FileCode, Globe, SearchX, TriangleAlert, Workflow, Code } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { searchItems } from './logic.js';

const ICON = { file: FileCode, function: Code, route: Workflow, endpoint: Globe, finding: TriangleAlert };
const LABEL = { file: 'File', function: 'Function', route: 'Route', endpoint: 'Client call', finding: 'Finding' };

function Highlight({ text, q }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

/** Jump to anything: files, functions, routes, client calls and findings. */
export default function Palette({ index, onPick, onClose }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef(null);
  const list = useRef(null);
  const results = useMemo(() => searchItems(index, q, 14), [index, q]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); onPick(results[active]); }
    else if (e.key === 'Tab') e.preventDefault(); // keep focus in the dialog
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search the project" onKeyDown={onKeyDown}>
        <input
          ref={input} autoFocus type="text" name="palette" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files, functions, routes and findings…"
          role="combobox" aria-expanded="true" aria-controls="palette-results" aria-activedescendant={results[active] ? `pal-${active}` : undefined} autoComplete="off" spellCheck={false}
        />
        <div className="results" id="palette-results" role="listbox" ref={list}>
          {!q && <p className="hint">Type to search. Try a file name, a function or a URL.</p>}
          {q && results.length === 0 && <p className="hint"><SearchX size={20} aria-hidden="true" style={{ verticalAlign: '-4px' }} /> Nothing matches “{q}”.</p>}
          {results.map((r, i) => {
            const Icon = ICON[r.type];
            return (
              <button type="button" role="option" id={`pal-${i}`} key={`${r.type}${r.id}`} className="item" aria-selected={i === active} onMouseMove={() => setActive(i)} onClick={() => onPick(r)}>
                <Icon size={16} aria-hidden="true" />
                <span className="t" translate="no"><Highlight text={r.label} q={q} /></span>
                <span className="s">{LABEL[r.type]}{r.type !== 'file' && r.sub && r.type !== 'finding' ? ` · ${r.sub.split('/').pop()}` : ''}</span>
              </button>
            );
          })}
        </div>
        <div className="foot">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> to move</span>
          <span><span className="kbd"><CornerDownLeft size={11} aria-hidden="true" /></span> to open</span>
          <span><span className="kbd">Esc</span> to close</span>
        </div>
      </div>
    </div>
  );
}
