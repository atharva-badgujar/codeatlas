import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flowchartDiagram, renderMermaid, renderSvg, type ControlFlow } from '@codeatlas/architecture';
import { fsSource, scanRepo } from '@codeatlas/engine';
import { controlFlow, flowText, makeCtx } from '../src/index';

const TS = `export async function sync(user, opts) {
  const base = opts.base;
  const rows = await db.load(user.id);
  let total = 0;
  for (const r of rows) {
    total += r.amount;
    if (r.flag) {
      log(r);
      continue;
    }
  }
  if (!total) {
    throw new Error("empty");
  } else if (total > base) {
    total -= base;
  }
  try {
    await save(total);
  } catch (e) {
    report(e);
  }
  switch (user.kind) {
    case 'a': return 1;
    case 'b': break;
  }
  return total;
}
`;
const PY = `def sync(user, opts):
    """Sync one user."""
    base = opts.base
    rows = db.load(user.id)
    total = 0
    for r in rows:
        total += r.amount
        if r.flag:
            log(r)
            continue
    if not total:
        raise ValueError("empty")
    elif total > base:
        total -= base
    try:
        save(total)
    except Exception as e:
        report(e)
    while total > 10:
        total -= 1
        if total == 12:
            break
    return total
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-cfg-test-'));
fs.writeFileSync(path.join(dir, 'a.ts'), TS);
fs.writeFileSync(path.join(dir, 'b.py'), PY);
const scan = scanRepo(dir);
const ctx = makeCtx(scan.graph, fsSource(dir));
const fn = (file: string) => scan.graph.nodes.find((n) => n.kind === 'function' && n.loc?.file === file)!;
const flows = { ts: controlFlow(ctx, fn('a.ts'))!, py: controlFlow(ctx, fn('b.py'))! };
fs.rmSync(dir, { recursive: true, force: true });

const reach = (cfg: ControlFlow, from: string, forward = true): Set<string> => {
  const seen = new Set([from]);
  const todo = [from];
  while (todo.length) {
    const x = todo.pop()!;
    for (const e of cfg.edges) {
      const [a, b] = forward ? [e.from, e.to] : [e.to, e.from];
      if (a === x && !seen.has(b)) { seen.add(b); todo.push(b); }
    }
  }
  return seen;
};

describe('control-flow graphs', () => {
  for (const [lang, file] of [['ts', 'a.ts'], ['py', 'b.py']] as const) {
    it(`${lang}: every block is reachable from the start and reaches the end`, () => {
      const cfg = flows[lang];
      const start = cfg.nodes.find((n) => n.kind === 'start')!.id;
      const end = cfg.nodes.find((n) => n.kind === 'end')!.id;
      expect(reach(cfg, start).size).toBe(cfg.nodes.length);
      expect(reach(cfg, end, false).size).toBe(cfg.nodes.length);
    });
    it(`${lang}: E - N + 2 equals the McCabe complexity the analyzer computed independently`, () => {
      const cfg = flows[lang];
      expect(cfg.edges.length - cfg.nodes.length + 2).toBe(fn(file).meta?.complexity);
    });
  }

  it('labels branches and merges straight-line code', () => {
    const t = flowText(flows.ts);
    expect(t).toContain('[decision] if (r.flag)');
    expect(t).toContain('[loop] for (const r of rows)');
    expect(t).toContain('yes →');
    expect(t).toContain('repeat →');
    expect(t).toContain('error →');
    expect(t).toMatch(/const base = opts\.base \(\+2\)/);
    expect(flowText(flows.py)).toContain('[exit] raise ValueError("empty")');
  });

  it('draws as a top-to-bottom flowchart in SVG and Mermaid', () => {
    const d = flowchartDiagram(flows.ts);
    expect(d.type === 'graph' && d.direction).toBe('TB');
    expect(renderSvg(d, { theme: 'light' })).toContain('<svg');
    const m = renderMermaid(d);
    expect(m.startsWith('flowchart TB')).toBe(true);
    expect(m).toMatch(/\{"<b>if \(r\.flag\)/);
  });
});
