import React from 'react';
import { CallsPage, DepsPage, FlowPage, MapPage } from './pages-explore.jsx';
import { formatHash } from './logic.js';

const VIEWS = [
  ['deps', 'Dependencies'],
  ['calls', 'Call graph'],
  ['flow', 'Request flow'],
  ['map', 'Folder map'],
];

/** One tab, four ways to look at the structure. */
export function GraphPage(props) {
  const g = VIEWS.some(([id]) => id === props.params.g) ? props.params.g : 'deps';
  return (
    <div className="graph-wrap">
      <nav className="subnav" aria-label="Graph view">
        <div className="seg">
          {VIEWS.map(([id, label]) => (
            <a key={id} href={formatHash('graph', { g: id })} aria-current={g === id ? 'page' : undefined}>{label}</a>
          ))}
        </div>
      </nav>
      {g === 'deps' && <DepsPage {...props} />}
      {g === 'calls' && <CallsPage {...props} />}
      {g === 'flow' && <FlowPage {...props} />}
      {g === 'map' && <MapPage {...props} />}
    </div>
  );
}
