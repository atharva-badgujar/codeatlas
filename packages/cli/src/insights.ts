import fs from 'node:fs';
import path from 'node:path';
import { flowchartDiagram } from '@codeatlas/architecture';
import { areas, controlFlow, fileCoverage, makeCtx, type Ctx } from '@codeatlas/context';
import type { Graph } from '@codeatlas/core';
import { fsSource } from '@codeatlas/engine';
import { contextExtras } from './cache';

/** What the viewer's Insights pages show and cannot work out in the browser (clustering, git, coverage, the agent log). */
export interface Insights {
  areas: Array<{ id: string; label: string; files: string[]; functions: number; top: string[] }>;
  /** Per file: recent churn and fix commits from git, and the share of lines that ran in imported coverage. */
  files: Record<string, { churn?: number; fixes?: number; coverage?: number }>;
  history: { commits: number } | null;
  coverage: { format: string; importedAt: string } | null;
  agentLog: Array<{ at: string; tool: string; tokens: number; naive: number; files: string[] }>;
}

export function buildContext(graph: Graph, root: string, outDir: string): Ctx {
  return makeCtx(graph, fsSource(root), contextExtras(root, outDir));
}

export function buildInsights(ctx: Ctx, outDir: string): Insights {
  const files: Insights['files'] = {};
  for (const n of ctx.index.graph.nodes) {
    if (n.kind !== 'file') continue;
    const churn = ctx.history?.churn[n.name];
    const fixes = ctx.history?.fixes[n.name]?.length;
    const coverage = fileCoverage(ctx, n.name);
    if (churn !== undefined || fixes || coverage !== undefined) files[n.name] = { ...(churn !== undefined ? { churn: Math.round(churn) } : {}), ...(fixes ? { fixes } : {}), ...(coverage !== undefined ? { coverage } : {}) };
  }
  let agentLog: Insights['agentLog'] = [];
  try {
    agentLog = fs.readFileSync(path.join(outDir, 'agent-log.jsonl'), 'utf8').split('\n').filter(Boolean).slice(-500).map((l) => JSON.parse(l) as Insights['agentLog'][number]);
  } catch {
    /* no agent has used this project yet */
  }
  return {
    areas: areas(ctx),
    files,
    history: ctx.history ? { commits: ctx.history.commits } : null,
    coverage: ctx.evidence ? { format: ctx.evidence.format, importedAt: ctx.evidence.importedAt } : null,
    agentLog,
  };
}

/** A function's control flow as a diagram the viewer draws, or null. */
export function flowchartFor(ctx: Ctx, id: string) {
  const n = ctx.index.byId.get(id);
  if (!n || n.kind !== 'function') return null;
  const cfg = controlFlow(ctx, n);
  return cfg ? flowchartDiagram(cfg) : null;
}
