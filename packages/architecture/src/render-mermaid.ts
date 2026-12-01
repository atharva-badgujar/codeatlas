import type { Diagram, DiagramNode } from './model';

/** Mermaid text must not contain quotes, statement separators or entity starters inside labels. */
const clean = (s: string): string => s.replace(/"/g, "'").replace(/[;#]/g, ',').replace(/\s+/g, ' ').trim();

const shape = (n: DiagramNode, label: string): string => {
  switch (n.kind) {
    case 'datastore':
      return `[("${label}")]`;
    case 'broker':
      return `{{"${label}"}}`;
    case 'external-api':
    case 'terminal':
    case 'exit':
      return `(["${label}"])`;
    case 'decision':
      return `{"${label}"}`;
    default:
      return `["${label}"]`;
  }
};

/** Mermaid source for a diagram, for places that render it themselves (GitHub, GitLab, Notion, most wikis). */
export function renderMermaid(diagram: Diagram): string {
  if (diagram.type === 'sequence') {
    const id = new Map(diagram.participants.map((p, i) => [p.id, `p${i}`]));
    return [
      'sequenceDiagram',
      ...diagram.participants.map((p) => `  participant ${id.get(p.id)} as ${clean(p.title)}`),
      ...diagram.steps.map((s) => `  ${id.get(s.from)}${s.kind === 'http' ? '->>' : '->'}${id.get(s.to)}: ${clean(s.label)}`),
    ].join('\n');
  }

  const id = new Map(diagram.nodes.map((n, i) => [n.id, `n${i}`]));
  const lines = [`flowchart ${diagram.direction ?? 'LR'}`];
  for (const n of diagram.nodes) {
    const mark = n.change ? `${{ added: '+', removed: '\u2212', modified: '~' }[n.change]} ` : '';
    const label = [`<b>${mark}${clean(n.title)}</b>`, n.subtitle ? clean(n.subtitle) : '', n.badge ? `⚠ ${clean(n.badge)}` : ''].filter(Boolean).join('<br/>');
    lines.push(`  ${id.get(n.id)}${shape(n, label)}`);
  }
  // linkStyle counts only the edges that are drawn, so filter before numbering.
  const drawn = diagram.edges.filter((e) => id.has(e.from) && id.has(e.to));
  for (const e of drawn) {
    const arrow = e.style === 'dashed' ? '-.->' : '-->';
    lines.push(`  ${id.get(e.from)} ${arrow}${e.label ? `|"${clean(e.label)}"|` : ''} ${id.get(e.to)}`);
  }
  drawn.forEach((e, i) => {
    const color = e.change ? { added: '#15803d', removed: '#b91c1c', modified: '#b45309' }[e.change] : e.warn ? '#dc2626' : '';
    if (color) lines.push(`  linkStyle ${i} stroke:${color},stroke-width:2px`);
  });
  const green = diagram.nodes.filter((n) => n.change === 'added').map((n) => id.get(n.id));
  const red = diagram.nodes.filter((n) => n.change === 'removed').map((n) => id.get(n.id));
  const amber = diagram.nodes.filter((n) => n.change === 'modified').map((n) => id.get(n.id));
  if (green.length) lines.push('  classDef added stroke:#15803d,stroke-width:3px', `  class ${green.join(',')} added`);
  if (red.length) lines.push('  classDef removed stroke:#b91c1c,stroke-width:2px,stroke-dasharray:6 4', `  class ${red.join(',')} removed`);
  if (amber.length) lines.push('  classDef modified stroke:#b45309,stroke-width:2px,stroke-dasharray:2 3', `  class ${amber.join(',')} modified`);
  const outside = diagram.nodes.filter((n) => n.kind === 'outside').map((n) => id.get(n.id));
  if (outside.length > 0) {
    lines.push('  classDef outside stroke-dasharray:4 3,fill:none');
    lines.push(`  class ${outside.join(',')} outside`);
  }
  return lines.join('\n');
}
