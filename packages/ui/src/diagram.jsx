import React, { useEffect, useRef } from 'react';

/**
 * Shows an SVG made by @codeatlas/architecture and makes its boxes and steps usable: click or press Enter to select,
 * double-click a box to open it. The SVG is a string we generate ourselves (all text escaped), drawn once per change;
 * selection is painted on afterwards so the diagram never redraws or loses scroll position when you click.
 */
export function SvgDiagram({ svg, label, selectedNode, selectedStep, onNode, onOpenNode, onStep, actual = false }) {
  const ref = useRef(null);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    for (const el of root.querySelectorAll('.node')) el.classList.toggle('selected', el.getAttribute('data-node') === selectedNode);
    for (const el of root.querySelectorAll('.step')) el.classList.toggle('selected', el.getAttribute('data-step') === String(selectedStep));
  }, [svg, selectedNode, selectedStep]);

  const found = (e) => ({ node: e.target.closest?.('.node'), step: e.target.closest?.('.step') });
  const pick = ({ node, step }) => {
    if (node) onNode?.(node.getAttribute('data-node'));
    else if (step) onStep?.(Number(step.getAttribute('data-step')));
    return Boolean(node || step);
  };

  return (
    <div
      ref={ref}
      className={`archsvg${actual ? ' actual' : ''}`}
      role="group"
      aria-label={label}
      onClick={(e) => pick(found(e))}
      onDoubleClick={(e) => {
        const { node } = found(e);
        if (node) onOpenNode?.(node.getAttribute('data-node'));
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && pick(found(e))) e.preventDefault();
      }}
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
