import { Check, Copy, Terminal } from 'lucide-react';
import React, { useState } from 'react';
import { mcpSnippets } from './logic.js';

const TOOLS = [
  ['codeatlas_overview', 'Size of the project and open issues by type and severity.'],
  ['codeatlas_list_findings', 'Issues, most serious first; filter by severity, type or file.'],
  ['codeatlas_get_finding', 'One issue with its explanation and the code at every location.'],
  ['codeatlas_file_findings', 'Open issues in one file, before editing it.'],
  ['codeatlas_find_symbol', 'Find functions, routes or files by name.'],
  ['codeatlas_call_graph', 'Who calls a function and what it calls, up to 3 hops.'],
  ['codeatlas_rescan', 'Scan again after a fix and report what was fixed and what is new.'],
  ['codeatlas_review_changes', 'Review uncommitted changes, a branch or a commit.'],
  ['codeatlas_dismiss_finding', 'Mark an issue as a false positive, won’t fix or intentional.'],
  ['codeatlas_reopen_finding', 'Undo a dismissal.'],
];

const PROMPTS = [
  'Use codeatlas to list the major issues in this project and fix them one at a time. Check callers with codeatlas_call_graph before changing a function, and run codeatlas_rescan after each fix.',
  'Use codeatlas_review_changes on my uncommitted changes and fix anything it flags as major.',
  'Find duplicate code with codeatlas (kind duplicate-code), merge the copies into one shared function, and confirm with codeatlas_rescan.',
];

function CodeCopy({ text, copy, label, wrap = false }) {
  const [done, setDone] = useState(false);
  return (
    <div className="codecopy">
      <pre translate="no" className={wrap ? 'wrap' : undefined}>{text}</pre>
      <button type="button" className="btn sm" aria-label={label} onClick={() => { copy(text, 'Copied'); setDone(true); setTimeout(() => setDone(false), 1500); }}>
        {done ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />} {done ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function AgentsPage({ data, env, copy }) {
  const project = data.meta.project ?? data.meta.root;
  const command = env?.onPath || !env ? ['codeatlas'] : [env.node, env.launcher];
  const snippets = mcpSnippets(project, command);
  const [client, setClient] = useState(snippets[0].client);
  const chosen = snippets.find((s) => s.client === client) ?? snippets[0];

  return (
    <div className="container">
      <div className="pagehead">
        <div>
          <h1>Connect an AI agent</h1>
          <p>codeatlas speaks MCP, so Claude Code, Codex, OpenCode, Cursor and other agents can read these issues, look at the code behind them, check who calls what before changing it, and rescan to confirm a fix.</p>
        </div>
      </div>
      <div className="layout">
        <div className="steps">
          <section className="step">
            <span className="n" aria-hidden="true">1</span>
            <div className="step-body">
              <h2>Make the command available</h2>
              {env?.onPath !== false ? (
                <p className="muted"><span className="label good">ready</span> <code>codeatlas</code> is on your PATH.</p>
              ) : (
                <>
                  <p className="muted">The snippets below use the full path, which works as is. To use the short <code>codeatlas</code> command instead, run this once in the codeatlas folder:</p>
                  <CodeCopy text="npm link" copy={copy} label="Copy install command" />
                </>
              )}
            </div>
          </section>
          <section className="step">
            <span className="n" aria-hidden="true">2</span>
            <div className="step-body">
              <h2>Add codeatlas to your agent</h2>
              <div className="seg" role="group" aria-label="AI agent">
                {snippets.map((s) => <button key={s.client} type="button" aria-pressed={client === s.client} onClick={() => setClient(s.client)}>{s.client}</button>)}
              </div>
              <p className="muted small"><Terminal size={13} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> {chosen.where}</p>
              <CodeCopy text={chosen.text} copy={copy} label={`Copy ${chosen.client} configuration`} />
              <p className="faint small">Same text as <code>codeatlas mcp --print-config {project}</code>.</p>
            </div>
          </section>
          <section className="step">
            <span className="n" aria-hidden="true">3</span>
            <div className="step-body">
              <h2>Ask your agent</h2>
              {PROMPTS.map((p) => <CodeCopy key={p} text={p} copy={copy} label="Copy prompt" wrap />)}
            </div>
          </section>
        </div>
        <aside className="sidebar" aria-label="What the agent gets">
          <section>
            <h3>Tools the agent gets</h3>
            <table className="table" style={{ border: '1px solid var(--line)' }}>
              <tbody>
                {TOOLS.map(([name, what]) => (
                  <tr key={name}><td><code>{name}</code><div className="faint small">{what}</div></td></tr>
                ))}
              </tbody>
            </table>
          </section>
          <section>
            <h3>Safe by design</h3>
            <p className="muted small">The server runs on this computer over stdio. It never edits code: the agent does the editing, codeatlas only reads the project. Dismissals are saved in codeatlas’s own results folder.</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
