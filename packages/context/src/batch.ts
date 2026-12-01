import { apiSurface } from './api';
import { flowReport } from './cfg';
import { riskReport } from './history';
import { dataReport } from './data';
import { contextPack, readSymbol } from './read';
import { impact, tracePath } from './paths';
import { outline, repoMap } from './map';
import { answer, Meter, type Answer, type Ctx } from './symbols';
import { testsFor } from './tests';
import { usages } from './usages';
import { estimateTokens, fmtTokens } from './tokens';

export type BatchOp = { op: 'map' | 'outline' | 'symbol' | 'skeleton' | 'usages' | 'impact' | 'tests' | 'api' | 'task' | 'flow' | 'risk' | 'data'; arg?: string; budget?: number } | { op: 'trace'; arg: string; to: string };

export const MAX_BATCH = 8;

const strip = (text: string): string => text.replace(/\n?\[~[^\]]*\]$/, '');

/**
 * Several questions in one call. Every separate tool call costs the agent a round trip and a turn of overhead, so
 * asking for the outline, the symbol and its usages together is cheaper than three calls. One cost line at the end.
 */
export function runBatch(ctx: Ctx, ops: BatchOp[]): Answer {
  const meter = new Meter(ctx);
  const parts: string[] = [];
  let tokens = 0;
  const touched = new Set<string>();
  for (const op of ops.slice(0, MAX_BATCH)) {
    const need = 'arg' in op && op.arg ? op.arg : '';
    let a: Answer;
    switch (op.op) {
      case 'map': a = repoMap(ctx, { budget: op.budget, focus: need || undefined }); break;
      case 'outline': a = outline(ctx, need); break;
      case 'symbol': a = readSymbol(ctx, need); break;
      case 'skeleton': a = readSymbol(ctx, need, { mode: 'skeleton' }); break;
      case 'flow': a = flowReport(ctx, need); break;
      case 'risk': a = riskReport(ctx); break;
      case 'data': a = dataReport(ctx, need || undefined); break;
      case 'usages': a = usages(ctx, need); break;
      case 'impact': a = impact(ctx, need); break;
      case 'tests': a = testsFor(ctx, need); break;
      case 'api': a = apiSurface(ctx, need || undefined); break;
      case 'task': a = contextPack(ctx, { task: need, budget: op.budget }); break;
      case 'trace': a = tracePath(ctx, need, op.to); break;
      default: a = answer(`Unknown op.`, meter);
    }
    parts.push(`### ${op.op}${need ? ` ${need}` : ''}${op.op === 'trace' ? ` → ${op.to}` : ''}\n${strip(a.text)}`);
    tokens += a.tokens;
    for (const f of a.fileList) { touched.add(f); meter.touch(f); }
  }
  if (ops.length > MAX_BATCH) parts.push(`(only the first ${MAX_BATCH} of ${ops.length} questions were answered)`);
  const body = parts.join('\n\n');
  const naive = meter.naive();
  const footer = naive > tokens * 1.3 ? `\n[~${fmtTokens(tokens)} tokens in all. Reading the ${touched.size} files these draw on would be ~${fmtTokens(naive)}.]` : `\n[~${fmtTokens(estimateTokens(body))} tokens]`;
  return { text: body + footer, tokens: estimateTokens(body + footer), naive, files: touched.size, fileList: [...touched].sort() };
}
