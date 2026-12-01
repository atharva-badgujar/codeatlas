import { Search, X } from 'lucide-react';
import React from 'react';
import { severityOf } from './logic.js';

export const CERTAINTY_HELP = {
  certain: 'Proven from the code.',
  likely: 'Strong evidence. Review before acting.',
  possible: 'A hint only. It may be a public API, a dynamic call or something outside this repo.',
};

export const Pill = ({ finding }) => {
  const sev = severityOf(finding);
  return (
    <span className={`pill ${sev.cls}`} title={`${sev.label} (${sev.kind}). How sure: ${finding.certainty}. ${CERTAINTY_HELP[finding.certainty]}`}>
      {sev.label}
    </span>
  );
};

export function Segmented({ label, value, onChange, options }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="n">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export const SearchField = React.forwardRef(function SearchField({ value, onChange, placeholder, label, onKeyDown }, ref) {
  return (
    <div className="field">
      <Search size={15} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        name="q"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
      />
      {value && (
        <button type="button" className="btn quiet icon sm clear" onClick={() => onChange('')} aria-label="Clear search">
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
});

export function Empty({ icon: Icon, title, children }) {
  return (
    <div className="empty">
      {Icon && <Icon size={28} strokeWidth={1.5} aria-hidden="true" />}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

/** `server/api/` dimmed, `file.js` bold: the file name is what people scan for. */
export function Path({ dir, name }) {
  return (
    <span className="path" translate="no">
      {dir && <span className="dir">{dir}</span>}
      <span className="name">{name}</span>
    </span>
  );
}

export const plural = (n, one, many = `${one}s`) => `${new Intl.NumberFormat().format(n)} ${n === 1 ? one : many}`;
export const fmt = (n) => new Intl.NumberFormat().format(n);
