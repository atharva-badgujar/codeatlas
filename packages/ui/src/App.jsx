import { Bot, CircleDot, Code, Lightbulb, GitPullRequest, Layers, LayoutDashboard, Link2, Lock, Network, PanelLeftClose, PanelLeftOpen, Search, Waypoints, Workflow } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Palette from './Palette.jsx';
import Topbar from './Topbar.jsx';
import { isSnapshot } from './api.js';
import { loadData } from './data.js';
import { formatHash, parseHash, sevKey } from './logic.js';
import { fmt } from './ui.jsx';
import { canBack, canForward, describeRoute, isPinned, pruneStale, pushRecent, replaceCurrent, startTrail, togglePin, visit } from './trail.js';
import { AgentsPage } from './pages-agents.jsx';
import { InsightsPage } from './pages-insights.jsx';
import { CodePage } from './pages-code.jsx';
import { GraphPage } from './pages-graph.jsx';
import { IssuePage, IssuesPage } from './pages-issues.jsx';
import { FlowsPage } from './pages-flows.jsx';
import { MapsPage } from './pages-maps.jsx';
import { Overview } from './pages-overview.jsx';
import { ReviewEmpty, ReviewPage } from './pages-review.jsx';
import { SystemPage } from './pages-system.jsx';

const TABS = [
  { id: 'system', label: 'System', icon: Layers },
  { id: 'flows', label: 'Flows', icon: Workflow },
  { id: 'maps', label: 'Maps', icon: Waypoints },
  { id: 'review', label: 'Review', icon: GitPullRequest },
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'issues', label: 'Issues', icon: CircleDot },
  { id: 'code', label: 'Code', icon: Code },
  { id: 'graph', label: 'Graph', icon: Network },
  { id: 'insights', label: 'Insights', icon: Lightbulb },
  { id: 'agents', label: 'Agents', icon: Bot },
];
// Older links keep working.
const LEGACY = { findings: ['issues', {}], deps: ['graph', { g: 'deps' }], calls: ['graph', { g: 'calls' }], flow: ['graph', { g: 'flow' }], map: ['graph', { g: 'map' }] };
/** A shared file has no agent to connect to, so that page is left out. */
const tabsFor = (shared) => (shared ? TABS.filter((t) => t.id !== 'agents') : TABS);
const TITLES = { system: 'System', flows: 'Flows', maps: 'Maps', overview: 'Overview', issues: 'Issues', issue: 'Issue', code: 'Code', graph: 'Graph', review: 'Review', insights: 'Insights', agents: 'Agents' };

/** The URL is the state: tab, filters, selection and open file all live in the hash. */
function useRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  const [trail, setTrail] = useState(() => startTrail(window.location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseHash(window.location.hash));
      setTrail((t) => visit(t, window.location.hash));
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const navigate = useCallback((view, params = {}, { replace = false } = {}) => {
    const hash = formatHash(view, params);
    if (replace) {
      window.history.replaceState(null, '', hash);
      setRoute(parseHash(hash));
      setTrail((t) => replaceCurrent(t, hash));
    } else window.location.hash = hash;
  }, []);
  return [route, navigate, trail];
}

/** localStorage can throw (private windows, blocked storage): the sidebar just forgets then. */
const store = {
  get: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* not persisted */ } },
};

const readList = (k) => {
  try { const v = JSON.parse(store.get(`codeatlas.${k}`) ?? '[]'); return Array.isArray(v) ? v.filter((e) => e && typeof e.key === 'string' && typeof e.href === 'string') : []; } catch { return []; }
};

const Mark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square" aria-hidden="true">
    <rect x="3" y="3" width="6" height="6" /><rect x="15" y="5" width="6" height="6" /><rect x="7" y="15" width="6" height="6" /><path d="M9 6h6M6 9v6M18 11l-6 4" />
  </svg>
);

export default function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [triage, setTriageState] = useState({});
  const [route, navigate, trail] = useRoute();
  const [recent, setRecent] = useState([]);
  const [pins, setPins] = useState([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => store.get('codeatlas.rail') === 'collapsed');
  const [toast, setToast] = useState('');
  const toastTimer = useRef(0);
  const content = useRef(null);

  useEffect(() => {
    loadData()
      .then((d) => {
        setData(d);
        setTriageState(d.triage ?? {});
        const key = d.meta.project ?? d.meta.root;
        setRecent(pruneStale(readList(`recent:${key}`), d));
        setPins(pruneStale(readList(`pins:${key}`), d));
      })
      .catch((e) => setError(e.message));
  }, []);

  const [legacyView, legacyParams] = LEGACY[route.view] ?? [];
  const view = legacyView ?? (TITLES[route.view] ? route.view : data?.review ? 'review' : 'system');
  const params = legacyView ? { ...legacyParams, ...route.params } : route.params;
  const setParams = useCallback((patch, { push = false } = {}) => navigate(view, { ...params, ...patch }, { replace: !push }), [navigate, view, params]);
  const go = useCallback((next, nextParams = {}) => navigate(next, nextParams), [navigate]);
  const openLoc = useCallback((loc) => go('code', { file: loc.file, line: loc.startLine }), [go]);

  const say = useCallback((message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2000);
  }, []);
  const copy = useCallback((text, message = 'Copied') => {
    navigator.clipboard?.writeText(text).then(() => say(message)).catch(() => say('Copy was blocked by the browser'));
  }, [say]);
  const toggleRail = useCallback(() => {
    setCollapsed((c) => {
      store.set('codeatlas.rail', c ? 'open' : 'collapsed');
      return !c;
    });
  }, []);
  const onTriage = useCallback(async (id, state, reason, note) => {
    if (isSnapshot()) return say('This is a shared, read-only copy. Dismissing issues works in your own codeatlas.');
    try {
      const res = await fetch('/api/triage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, state, reason, note }) });
      if (!res.ok) throw new Error(String(res.status));
      setTriageState(await res.json());
      say(state === 'dismissed' ? 'Issue dismissed' : 'Issue reopened');
    } catch {
      say('Could not save. Is the viewer still running?');
    }
  }, [say]);

  const place = data ? describeRoute(view, params, data) : null;
  const projectKey = data ? data.meta.project ?? data.meta.root : '';
  const placeKey = place?.key;
  useEffect(() => {
    if (!place) return;
    setRecent((list) => {
      const next = pushRecent(list, { key: place.key, title: place.title, section: place.section, href: window.location.hash });
      store.set(`codeatlas.recent:${projectKey}`, JSON.stringify(next));
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey, projectKey]);
  const onPin = useCallback((entry) => {
    setPins((list) => {
      const next = togglePin(list, entry);
      store.set(`codeatlas.pins:${projectKey}`, JSON.stringify(next));
      return next;
    });
  }, [projectKey]);
  const up = place ? [...place.crumbs].reverse().slice(1).find((c) => c.href)?.href : undefined;
  const tabsRef = useRef(TABS);
  tabsRef.current = tabsFor(data?.shared);
  const upRef = useRef(up);
  upRef.current = up;

  useEffect(() => {
    document.title = `${place?.title ?? TITLES[view] ?? 'Overview'} · codeatlas`;
    if (content.current) content.current.scrollTop = 0;
  }, [view, params.id, params.file, placeKey]);

  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(input|textarea|select)$/i.test(document.activeElement?.tagName ?? '');
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setPaletteOpen((o) => !o); }
      else if (typing || paletteOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      else if (e.key === '/') { e.preventDefault(); setPaletteOpen(true); }
      else if (e.key === '?') { e.preventDefault(); setHelpOpen((o) => !o); }
      else if (e.key === 'u' && upRef.current) { e.preventDefault(); window.location.hash = upRef.current; }
      else if (e.key === 'h') { e.preventDefault(); document.querySelector('.places button[aria-haspopup]')?.click(); }
      else if (e.key === '[') { e.preventDefault(); toggleRail(); }
      else if (/^[1-9]$/.test(e.key) && tabsRef.current[Number(e.key) - 1]) { e.preventDefault(); window.location.hash = formatHash(tabsRef.current[Number(e.key) - 1].id); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [paletteOpen, toggleRail]);

  if (error) return <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>Could not load the scan: {error}. Run <code>codeatlas</code> in your project folder to create one.</div>;
  if (!data) return <div style={{ display: 'grid', placeItems: 'center', height: '100%' }} role="status" className="muted">Loading scan…</div>;

  const project = data.meta.project ?? data.meta.root;
  const parts = project.split('/').filter(Boolean);
  const openCount = data.findings.filter((f) => !triage[f.id]).length;
  const pick = (item) => {
    setPaletteOpen(false);
    if (item.type === 'file') go('code', { file: item.file });
    else if (item.type === 'function') go('maps', { m: 'calls', t: item.id });
    else if (item.type === 'route') go('flows', { route: item.id });
    else if (item.type === 'endpoint') go('graph', { g: 'flow', focus: item.id });
    else go('issue', { id: item.id });
  };
  const page = { data, triage, params, setParams, openLoc, go, copy, onTriage, env: data.env };
  const activeTab = view === 'issue' ? 'issues' : view;
  const fills = view === 'code' || view === 'graph';

  const sev = (k) => data.findings.filter((f) => !triage[f.id] && sevKey(f) === k).length;
  const when = data.meta.scannedAt ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(data.meta.scannedAt)) : '';

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="app" data-rail={collapsed ? 'collapsed' : 'open'}>
        <nav className="rail" aria-label="Sections">
          <a className="rail-brand" href={formatHash('system')} aria-label="codeatlas home">
            <span className="mark"><Mark /></span><span className="word">codeatlas</span>
          </a>
          <div className="rail-project" title={project}><strong translate="no">{parts[parts.length - 1] ?? project}</strong><span translate="no">{parts.slice(-3, -1).join('/')}</span></div>
          <button type="button" className="searchbtn" title="Search (/ or Ctrl K)" onClick={() => setPaletteOpen(true)} aria-label="Search files, functions, routes and issues" aria-keyshortcuts="/ Control+K Meta+K">
            <Search size={15} aria-hidden="true" /><span className="t">Search</span><span className="kbd">/</span>
          </button>
          <div className="navlist">
            {tabsFor(data.shared).map((t, i) => (
              <a key={t.id} className="navitem" href={formatHash(t.id)} title={`${t.label} (${i + 1})`} aria-current={activeTab === t.id ? 'page' : undefined} aria-keyshortcuts={String(i + 1)}>
                <t.icon size={16} aria-hidden="true" />
                <span className="lbl">{t.label}</span>
                {t.id === 'issues' && <span className="counter">{openCount}</span>}
                {t.id === 'review' && data.review && <span className="counter">{data.review.comments.length}</span>}
                <span className="navkey" aria-hidden="true">{i + 1}</span>
              </a>
            ))}
          </div>
          <button type="button" className="railtoggle" onClick={toggleRail} aria-expanded={!collapsed} title={collapsed ? 'Expand sidebar ([)' : 'Collapse sidebar ([)'}>
            {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
            <span className="lbl">{collapsed ? 'Expand sidebar' : 'Collapse sidebar'}</span>
            <span className="navkey" aria-hidden="true">[</span>
          </button>
          <div className="rail-foot"><Lock size={13} aria-hidden="true" /><span>{data.shared ? 'A read-only copy. It runs in your browser and sends nothing anywhere.' : 'Runs on this computer. Reads your code, never changes it.'}</span></div>
        </nav>

        <div className="stage">
        <Topbar place={place} back={canBack(trail)} forward={canForward(trail)} onBack={() => window.history.back()} onForward={() => window.history.forward()} up={up} recent={recent} pins={pins} isPinned={(k) => isPinned(pins, k)} onPin={onPin} />
        <main className="content" id="main" tabIndex={-1} ref={content} style={fills ? { overflow: 'hidden' } : undefined}>
          {view === 'system' && <SystemPage {...page} />}
          {view === 'flows' && <FlowsPage {...page} />}
          {view === 'maps' && <MapsPage {...page} />}
          {view === 'overview' && <Overview {...page} />}
          {view === 'issues' && <IssuesPage {...page} />}
          {view === 'issue' && <IssuePage key={params.id} {...page} />}
          {view === 'code' && <CodePage {...page} />}
          {view === 'graph' && <GraphPage {...page} />}
          {view === 'review' && (data.review ? <ReviewPage {...page} /> : <ReviewEmpty {...page} />)}
          {view === 'insights' && <InsightsPage {...page} />}
          {view === 'agents' && <AgentsPage {...page} />}
        </main>
        </div>

        <footer className="statusbar" aria-label="Scan status">
          <span className="live">{data.shared ? '■ shared copy · read-only' : '■ local · read-only'}</span>
          <span className="hide-sm" translate="no">{parts.slice(-2).join('/')}</span>
          <span className="hide-sm">{fmt(data.graph.nodes.filter((n) => n.kind === 'file').length)} files</span>
          <span className="sevs">
            {['major', 'minor', 'nitpick'].map((k) => (
              <a key={k} href={formatHash('issues', { q: `is:open severity:${k}` })} title={`Show ${sev(k)} open ${k} issues`}><i className={`c-${k}`} />{sev(k)}</a>
            ))}
          </span>
          {when && <span className="hide-sm">scanned {when}</span>}
          {data.shared && <span className="hide-sm" title={data.shared.note}>{data.shared.source ? 'with code' : 'structure only'}</span>}
          <span className="grow" />
          <button type="button" onClick={() => copy(window.location.href, 'Link to this view copied')} title="Copy a link to exactly what you are looking at"><Link2 size={13} aria-hidden="true" /> copy link</button>
          <button type="button" onClick={() => setHelpOpen(true)} aria-label="Keyboard shortcuts">? shortcuts</button>
        </footer>
      </div>

      {helpOpen && (
        <div className="help" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.target === e.currentTarget && setHelpOpen(false)} onKeyDown={(e) => e.key === 'Escape' && setHelpOpen(false)}>
          <div className="help-box">
            <h2>Keyboard shortcuts</h2>
            <dl>
              <dt><span className="kbd">1</span>–<span className="kbd">8</span></dt><dd>Switch section</dd>
              <dt><span className="kbd">/</span> <span className="kbd">Ctrl K</span></dt><dd>Search files, functions, routes, issues</dd>
              <dt><span className="kbd">Alt</span> <span className="kbd">←</span> <span className="kbd">→</span></dt><dd>Back and forward through places you visited</dd>
              <dt><span className="kbd">u</span></dt><dd>Up one level (folder, section)</dd>
              <dt><span className="kbd">h</span></dt><dd>Pinned and recent places</dd>
              <dt><span className="kbd">[</span></dt><dd>Collapse or expand the sidebar</dd>
              <dt><span className="kbd">f</span></dt><dd>Full screen, on a graph</dd>
              <dt><span className="kbd">j</span> <span className="kbd">k</span></dt><dd>Move through issues</dd>
              <dt><span className="kbd">↵</span></dt><dd>Open the selected issue</dd>
              <dt><span className="kbd">?</span></dt><dd>This help</dd>
              <dt><span className="kbd">Esc</span></dt><dd>Close</dd>
            </dl>
            <div style={{ padding: '0 16px 16px' }}><button type="button" className="btn sm" autoFocus onClick={() => setHelpOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
      {paletteOpen && <Palette index={data.searchIndex} onPick={pick} onClose={() => setPaletteOpen(false)} />}
      <div className="sr-only" role="status" aria-live="polite">{toast}</div>
      {toast && <div className="toast" aria-hidden="true">{toast}</div>}
    </>
  );
}
