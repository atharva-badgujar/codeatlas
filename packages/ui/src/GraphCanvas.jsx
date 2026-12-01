import { Expand, Minus, Plus, Scan, Shrink } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { HEADER_PAD, edgeMidpoint, edgePath } from './graphLayout.js';

const MIN_K = 0.2;
const MAX_K = 2.2;
const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (t) => 1 - (1 - t) ** 3;

const KIND_NAME = { dir: 'folder', file: 'file', function: 'function', route: 'route', endpoint: 'client call', outside: 'outside this view', more: 'more' };

/**
 * Interactive graph: cards are real buttons (crisp text, keyboard and screen-reader friendly), edges are SVG
 * paths underneath. Hover or select a card and everything not connected to it fades; outgoing links turn
 * white, incoming links blue. Scroll to zoom, drag to pan.
 *
 * `cards`: [{ id, x, y, w, h, kind, title, sub, badge, badgeTone, method, cycle, dashed }]
 * `edges`: [{ id, from, to, points, count, style: 'solid'|'dashed'|'dotted', cycle, label }]
 * `columns`: optional [{ x, w, label, sub }] headings drawn above the cards.
 * `cards`, `edges` and `columns` must be memoised.
 */
export default function GraphCanvas({
  cards, edges, columns, width, height, selectedId, focusId, matchIds, onSelect, onOpen, label, legend, children,
  insetRight = 0, minInitialZoom = 0.7, captions, startId,
}) {
  const host = useRef(null);
  const shell = useRef(null);
  const [full, setFull] = useState(false);
  const [touched, setTouched] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const [hoverId, setHoverId] = useState(null);
  const [dragging, setDragging] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const anim = useRef(0);
  const drag = useRef(null);
  const lastKey = useRef(null);
  const lastSelected = useRef(null);

  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const links = useMemo(() => {
    const out = new Map();
    const inn = new Map();
    for (const e of edges) {
      if (!out.has(e.from)) out.set(e.from, []);
      if (!inn.has(e.to)) inn.set(e.to, []);
      out.get(e.from).push(e);
      inn.get(e.to).push(e);
    }
    return { out, inn };
  }, [edges]);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const animateTo = useCallback((target, ms = 320) => {
    cancelAnimationFrame(anim.current);
    const from = viewRef.current;
    if (reduceMotion() || ms === 0) {
      setView(target);
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const t = clamp((now - t0) / ms, 0, 1);
      const e = ease(t);
      setView({ k: from.k + (target.k - from.k) * e, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e });
      if (t < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, []);

  /** View that shows `box` ({x1,y1,x2,y2}) centred in the free area, no closer than `maxK`. */
  const viewFor = useCallback((box, { maxK = 1.15, pad = 56, minK = MIN_K } = {}) => {
    const w = Math.max(size.w - insetRight, 100);
    const h = Math.max(size.h, 100);
    const bw = Math.max(box.x2 - box.x1, 1);
    const bh = Math.max(box.y2 - box.y1, 1);
    const k = clamp(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh), minK, maxK);
    return { k, x: w / 2 - k * (box.x1 + bw / 2), y: h / 2 - k * (box.y1 + bh / 2) };
  }, [size, insetRight]);

  const fitAll = useCallback((ms = 300) => animateTo(viewFor({ x1: 0, y1: 0, x2: width, y2: height }, { maxK: 1.1 }), ms), [animateTo, viewFor, width, height]);

  // First view of a new graph: show all of it, but never so small that the text is unreadable.
  const key = useMemo(() => `${cards.length}:${edges.length}:${width}:${height}:${cards[0]?.id}`, [cards, edges, width, height]);
  useEffect(() => {
    if (!size.w || lastKey.current === key) return;
    lastKey.current = key;
    const all = viewFor({ x1: 0, y1: 0, x2: width, y2: height }, { maxK: 1.1 });
    const focus = cardById.get(startId ?? focusId) ?? null;
    if (all.k < minInitialZoom) {
      const centre = focus ?? cards[0];
      const w = Math.max(size.w - insetRight, 100);
      const k = minInitialZoom;
      setView(centre ? { k, x: w / 2 - k * (centre.x + centre.w / 2), y: size.h / 2 - k * (centre.y + centre.h / 2) } : all);
    } else {
      setView(all);
    }
    lastSelected.current = null;
  }, [key, size, viewFor, width, height, focusId, startId, cardById, cards, minInitialZoom, insetRight]);

  // Selecting a card brings it and its neighbours into view; deselecting returns to the whole picture.
  useEffect(() => {
    if (!size.w) return;
    const sel = selectedId ? cardById.get(selectedId) : null;
    if (sel) {
      const ids = new Set([sel.id, ...(links.out.get(sel.id) ?? []).map((e) => e.to), ...(links.inn.get(sel.id) ?? []).map((e) => e.from)]);
      const box = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
      for (const id of ids) {
        const c = cardById.get(id);
        if (!c) continue;
        box.x1 = Math.min(box.x1, c.x);
        box.y1 = Math.min(box.y1, c.y);
        box.x2 = Math.max(box.x2, c.x + c.w);
        box.y2 = Math.max(box.y2, c.y + c.h);
      }
      // If the whole neighbourhood is too spread out to read, stay on the selected card at a readable size instead.
      const whole = viewFor(box, { maxK: 1.1, minK: 0.05 });
      const w = Math.max(size.w - insetRight, 100);
      const k = 0.8;
      animateTo(whole.k >= 0.55 ? whole : { k, x: w / 2 - k * (sel.x + sel.w / 2), y: size.h / 2 - k * (sel.y + sel.h / 2) }, 340);
    } else if (lastSelected.current) {
      fitAll(340);
    }
    lastSelected.current = selectedId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Wheel zoom needs a non-passive listener, or the page scrolls instead.
  useEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      cancelAnimationFrame(anim.current);
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const v = viewRef.current;
      const k = clamp(v.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), MIN_K, MAX_K);
      setView({ k, x: px - (px - v.x) * (k / v.k), y: py - (py - v.y) * (k / v.k) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (f) => {
    const v = viewRef.current;
    const k = clamp(v.k * f, MIN_K, MAX_K);
    const cx = (size.w - insetRight) / 2;
    const cy = size.h / 2;
    animateTo({ k, x: cx - (cx - v.x) * (k / v.k), y: cy - (cy - v.y) * (k / v.k) }, 160);
  };

  // Full screen: the real Fullscreen API when the browser allows it (keeps the inspector and legend inside), else a fixed overlay.
  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === shell.current || shell.current?.classList.contains('is-expanded'));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFull = useCallback(async () => {
    const el = shell.current;
    if (!el) return;
    if (document.fullscreenElement === el || el.classList.contains('is-expanded')) {
      el.classList.remove('is-expanded');
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      setFull(false);
      return;
    }
    try {
      await el.requestFullscreen();
    } catch {
      el.classList.add('is-expanded'); // fullscreen blocked (iframe, old browser): fill the window instead
      setFull(true);
    }
  }, []);
  // The picture changes size when the mode flips: show all of it again.
  useEffect(() => {
    if (size.w) fitAll(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);

  const onPointerDown = (e) => {
    setTouched(true);
    if (e.button !== 0 || e.target.closest('.gnode, .zoom, .key, .inspector, .gcaption, .minimap')) return;
    cancelAnimationFrame(anim.current);
    drag.current = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) setDragging(true);
    d.moved = true;
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (d && !d.moved) onSelect?.(null);
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !selectedId && shell.current?.classList.contains('is-expanded')) {
      toggleFull(); // the fallback overlay has no native Esc
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      toggleFull();
      return;
    }
    if (e.target !== e.currentTarget) {
      if (e.key === 'Escape') onSelect?.(null);
      return;
    }
    if (e.key === '+' || e.key === '=') zoomBy(1.25);
    else if (e.key === '-') zoomBy(1 / 1.25);
    else if (e.key === '0') fitAll();
    else if (e.key === 'Escape') onSelect?.(null);
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = 80;
      const v = viewRef.current;
      animateTo({ ...v, x: v.x + (e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0), y: v.y + (e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0) }, 120);
    }
  };

  // What is highlighted: the hovered card, else the selected one.
  const activeId = hoverId ?? selectedId ?? null;
  const near = useMemo(() => {
    if (!activeId) return null;
    const s = new Set([activeId]);
    for (const e of links.out.get(activeId) ?? []) s.add(e.to);
    for (const e of links.inn.get(activeId) ?? []) s.add(e.from);
    return s;
  }, [activeId, links]);

  const showCounts = view.k >= 0.7;
  const ariaLabel = (c) => `${KIND_NAME[c.kind] ?? c.kind} ${c.title}${c.sub ? `, ${c.sub}` : ''}${c.badge ? `, ${c.badge} findings` : ''}`;

  return (
    <div className="canvas gcanvas" ref={shell}>
      <div
        ref={host} className={`gviewport${dragging ? ' is-dragging' : ''}`} role="group" aria-label={label} tabIndex={0}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}
      >
        <div className="glayer" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          {columns?.map((c, i) => (
            <div key={`col${i}`} className={`gcol${i % 2 ? ' alt' : ''}`} style={{ left: c.x - 14, width: c.w + 28, height: height + 28 }}>
              <div className="gcol-head" style={{ top: HEADER_PAD - 40 }}>
                <b>{c.label}</b>
                {c.sub && <span>{c.sub}</span>}
              </div>
            </div>
          ))}
          {captions?.map((c) => (
            <div key={c.text} className="gcaption" style={{ left: 0, top: c.y }}>{c.text}</div>
          ))}
          <svg className="gedges" width={width} height={height} aria-hidden="true">
            <defs>
              {[['base', 'var(--g-edge)'], ['out', 'var(--g-out)'], ['in', 'var(--g-in)'], ['bad', 'var(--bad)']].map(([id, fill]) => (
                <marker key={id} id={`ga-${id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0,1 L9,5 L0,9 z" style={{ fill }} />
                </marker>
              ))}
            </defs>
            {edges.map((e) => {
              const dir = !activeId ? '' : e.from === activeId ? 'out' : e.to === activeId ? 'in' : 'dim';
              const tone = dir === 'out' ? 'out' : dir === 'in' ? 'in' : e.cycle ? 'bad' : 'base';
              const strokeW = 1.2 + Math.min(Math.log2(e.count || 1) * 0.75, 3.3);
              const mid = edgeMidpoint(e.points);
              const text = e.count > 1 ? String(e.count) : '';
              return (
                <g key={e.id} className={`gedge ${dir} ${e.style ?? 'solid'}${e.cycle ? ' cycle' : ''}`}>
                  <path d={edgePath(e.points)} strokeWidth={dir === 'out' || dir === 'in' ? strokeW + 0.6 : strokeW} markerEnd={`url(#ga-${tone})`} />
                  {text && (dir === 'out' || dir === 'in' || (showCounts && dir !== 'dim')) && (
                    <g transform={`translate(${mid.x},${mid.y})`} className="gcount">
                      <rect x={-(text.length * 3.6 + 6)} y={-9} width={text.length * 7.2 + 12} height={18} />
                      <text textAnchor="middle" dominantBaseline="central">{text}</text>
                    </g>
                  )}
                  <title>{e.label ?? `${e.count > 1 ? `${e.count} links` : 'link'}`}</title>
                </g>
              );
            })}
          </svg>
          {cards.map((c) => {
            const cls = [
              'gnode', `k-${c.kind}`,
              activeId === c.id && 'is-active', near && near.has(c.id) && activeId !== c.id && 'is-near', near && !near.has(c.id) && 'is-dim',
              selectedId === c.id && 'is-sel', focusId === c.id && 'is-focus', matchIds?.has(c.id) && 'is-match', c.cycle && 'is-cycle', c.dashed && 'is-ghost',
            ].filter(Boolean).join(' ');
            return (
              <button
                key={c.id} type="button" className={cls} style={{ left: c.x, top: c.y, width: c.w, height: c.h }} aria-label={ariaLabel(c)} aria-pressed={selectedId === c.id}
                onClick={(e) => { e.stopPropagation(); onSelect?.(c.id); }} onDoubleClick={(e) => { e.stopPropagation(); onOpen?.(c.id); }}
                onMouseEnter={() => !drag.current && setHoverId(c.id)} onMouseLeave={() => setHoverId(null)} onFocus={() => setHoverId(c.id)} onBlur={() => setHoverId(null)}
              >
                {c.method && <span className={`gmethod ${c.method}`}>{c.method}</span>}
                <span className="gmain">
                  <span className="gtitle" translate="no">{c.title}</span>
                  {c.sub && <span className="gsub" translate="no">{c.sub}</span>}
                </span>
                {c.cycle && <span className="gcycle" title="Part of a circular import" aria-hidden="true">↻</span>}
                {c.badge > 0 && <span className={`gbadge ${c.badgeTone ?? 'warn'}`} title={`${c.badge} open findings`}>{c.badge}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="zoom" role="group" aria-label="View controls">
        <button type="button" onClick={toggleFull} aria-label={full ? 'Exit full screen' : 'Full screen'} title={full ? 'Exit full screen (Esc)' : 'Full screen (F)'}>
          {full ? <Shrink size={15} aria-hidden="true" /> : <Expand size={15} aria-hidden="true" />}
        </button>
        <button type="button" onClick={() => zoomBy(1.3)} aria-label="Zoom in" title="Zoom in (+)"><Plus size={16} aria-hidden="true" /></button>
        <div className="zoom-level" aria-live="off">{Math.round(view.k * 100)}%</div>
        <button type="button" onClick={() => zoomBy(1 / 1.3)} aria-label="Zoom out" title="Zoom out (−)"><Minus size={16} aria-hidden="true" /></button>
        <button type="button" onClick={() => fitAll()} aria-label="Fit to screen" title="Fit everything (0)"><Scan size={15} aria-hidden="true" /></button>
      </div>
      {full && <div className="gtitlechip"><b>{label}</b><span>Esc to exit full screen</span></div>}
      <Minimap cards={cards} width={width} height={height} view={view} size={size} selectedId={selectedId} onJump={(x, y) => { const v = viewRef.current; animateTo({ k: v.k, x: (size.w - insetRight) / 2 - v.k * x, y: size.h / 2 - v.k * y }, 220); }} />
      {legend && (
        <div className="key" aria-hidden="true">
          {legend.map((l) => (
            <span key={l.label}>
              <i className={l.line ? `line ${l.line}` : ''} style={l.color ? { background: `var(${l.color})` } : undefined} />
              {l.label}
            </span>
          ))}
        </div>
      )}
      {!touched && <div className="ghint" aria-hidden="true">Scroll to zoom · drag to pan · hover a card to trace its links · F for full screen</div>}
      {children}
    </div>
  );
}

/** Small overview of the whole graph with the visible part outlined; click or drag it to jump. */
function Minimap({ cards, width, height, view, size, selectedId, onJump }) {
  const W = 176;
  const H = 112;
  const scale = Math.min(W / Math.max(width, 1), H / Math.max(height, 1));
  const vis = { x: -view.x / view.k, y: -view.y / view.k, w: size.w / view.k, h: size.h / view.k };
  const fitsAll = vis.x <= 0 && vis.y <= 0 && vis.x + vis.w >= width && vis.y + vis.h >= height;
  const jump = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    onJump((e.clientX - r.left) / scale - (W - width * scale) / 2 / scale, (e.clientY - r.top) / scale - (H - height * scale) / 2 / scale);
  };
  if (cards.length < 8 || fitsAll || !size.w) return null;
  const ox = (W - width * scale) / 2;
  const oy = (H - height * scale) / 2;
  return (
    <svg
      className="minimap" width={W} height={H} role="img" aria-label="Overview map: click to move the view"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); jump(e); }} onPointerMove={(e) => e.buttons === 1 && jump(e)}
    >
      {cards.map((c) => <rect key={c.id} x={ox + c.x * scale} y={oy + c.y * scale} width={Math.max(2, c.w * scale)} height={Math.max(2, c.h * scale)} className={c.id === selectedId ? 'sel' : ''} />)}
      <rect className="view" x={ox + vis.x * scale} y={oy + vis.y * scale} width={vis.w * scale} height={vis.h * scale} />
    </svg>
  );
}
