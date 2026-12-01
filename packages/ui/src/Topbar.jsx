import { ArrowLeft, ArrowRight, ChevronRight, CornerLeftUp, History, Pin, PinOff } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

function Place({ entry, pinned, onPin, onClose }) {
  return (
    <li className="place">
      <a href={entry.href} onClick={onClose}>
        <span className="sec">{entry.section}</span>
        <span className="ttl" translate="no">{entry.title}</span>
      </a>
      <button type="button" className="btn quiet icon sm" onClick={() => onPin(entry)} aria-label={pinned ? `Unpin ${entry.title}` : `Pin ${entry.title}`} title={pinned ? 'Unpin' : 'Pin'}>
        {pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
      </button>
    </li>
  );
}

/**
 * The strip above every page: back/forward through places you have been, a clickable path to where you are,
 * and a list of pinned and recent places, so nobody needs the browser's back button to find their way.
 */
export default function Topbar({ place, back, forward, onBack, onForward, up, recent, pins, isPinned, onPin }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  const pinned = isPinned(place.key);
  const here = { key: place.key, title: place.title, section: place.section, href: window.location.hash };
  const others = recent.filter((r) => r.key !== place.key);

  return (
    <header className="topbar">
      <div className="steps" role="group" aria-label="History">
        <button type="button" className="btn quiet icon sm" disabled={!back} onClick={onBack} title="Back (Alt ←)" aria-label="Back"><ArrowLeft size={15} aria-hidden="true" /></button>
        <button type="button" className="btn quiet icon sm" disabled={!forward} onClick={onForward} title="Forward (Alt →)" aria-label="Forward"><ArrowRight size={15} aria-hidden="true" /></button>
        <a className={`btn quiet icon sm${up ? '' : ' off'}`} href={up || undefined} aria-disabled={!up} title="Up one level (u)" aria-label="Up one level"><CornerLeftUp size={15} aria-hidden="true" /></a>
      </div>

      <nav className="crumbs" aria-label="You are here">
        <ol>
          {place.crumbs.map((c, i) => {
            const last = i === place.crumbs.length - 1;
            return (
              <li key={`${i}:${c.label}`}>
                {i > 0 && <ChevronRight size={13} className="sep" aria-hidden="true" />}
                {c.href && !last ? <a href={c.href} translate="no">{c.label}</a> : <span aria-current={last ? 'page' : undefined} translate="no">{c.label}</span>}
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="places" ref={box}>
        <button type="button" className="btn quiet icon sm" aria-pressed={pinned} onClick={() => onPin(here)} title={pinned ? 'Unpin this place' : 'Pin this place'} aria-label={pinned ? 'Unpin this place' : 'Pin this place'}>
          {pinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />}
        </button>
        <button type="button" className="btn quiet sm" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} title="Pinned and recent places (h)">
          <History size={15} aria-hidden="true" /><span className="t">Recent</span>
        </button>
        {open && (
          <div className="pop" role="region" aria-label="Pinned and recent places">
            <h3>Pinned</h3>
            {pins.length ? <ul>{pins.map((p) => <Place key={p.key} entry={p} pinned onPin={onPin} onClose={() => setOpen(false)} />)}</ul> : <p className="muted">Pin a place with the pin button and it stays here.</p>}
            <h3>Recent</h3>
            {others.length ? <ul>{others.map((p) => <Place key={p.key} entry={p} pinned={isPinned(p.key)} onPin={onPin} onClose={() => setOpen(false)} />)}</ul> : <p className="muted">Places you visit show up here.</p>}
          </div>
        )}
      </div>
    </header>
  );
}
