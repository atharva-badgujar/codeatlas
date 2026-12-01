/* Every read the viewer makes goes through here. Served by `codeatlas`, the data comes from /api/*.
   In a file made by `codeatlas export`, the same data is embedded in the page, so nothing is fetched. */

let embedded;

/** The embedded snapshot, or null when the viewer is served live. */
export function snapshot() {
  if (embedded === undefined) {
    try {
      const el = document.getElementById('codeatlas-snapshot');
      embedded = el ? JSON.parse(el.textContent) : null;
    } catch {
      embedded = null;
    }
  }
  return embedded;
}

export const isSnapshot = () => snapshot() !== null;

/** `name` is the part after /api/: graph, findings, meta, architecture, triage, env, review. */
export async function apiJson(name) {
  const s = snapshot();
  if (s) {
    if (!(name in s.api)) throw new Error(`/api/${name}: not in this file`);
    return s.api[name];
  }
  const r = await fetch(`/api/${name}`);
  if (!r.ok) throw new Error(`/api/${name}: ${r.status}`);
  return r.json();
}

export async function apiReviewMarkdown() {
  const s = snapshot();
  if (s) return s.api.reviewMarkdown ?? '';
  const r = await fetch('/api/review.md');
  return r.ok ? r.text() : '';
}

/** `{ file, text }`; rejects with a message for the code view when the file is unavailable. */
export async function apiSource(file) {
  const s = snapshot();
  if (s) {
    const text = s.sources?.[file];
    if (text === undefined) throw new Error(s.sources ? 'not included in this shared file' : 'source code was left out of this shared file');
    return { file, text };
  }
  const r = await fetch(`/api/source?file=${encodeURIComponent(file)}`);
  if (!r.ok) throw new Error(r.status === 413 ? 'larger than 2 MB' : `HTTP ${r.status}`);
  return r.json();
}

/** A function's control-flow diagram, or null. Shared files do not carry flowcharts (they are drawn on demand). */
export async function apiFlowchart(id) {
  if (snapshot()) throw new Error('Flowcharts are drawn by a running codeatlas and are not part of shared files.');
  const r = await fetch(`/api/flowchart?id=${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
