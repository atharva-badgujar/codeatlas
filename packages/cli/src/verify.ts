import { findingSeverity, isTestPath, severityRank, type Finding } from '@codeatlas/core';
import { changesWith, observed, scopeCheck, estimateTokens, fmtTokens, makeCtx, projectCommands, runTests, signatureChanges, testsForNodes } from '@codeatlas/context';
import { loadEvidence, loadHistory } from './cache';
import { readPlan } from './memory';
import { workDir } from './paths';
import { fsSource } from '@codeatlas/engine';
import { reviewRepo, suggestRange, type Review } from '@codeatlas/review';

const LABEL = { major: 'Major', minor: 'Minor', nitpick: 'Nitpick' } as const;
const at = (f: Finding): string => (f.evidence[0] ? `${f.evidence[0].file}:${f.evidence[0].startLine}` : '');

/**
 * The short answer to "did my edit break anything?": what is new and wrong, which callers a changed signature leaves
 * behind, and which tests to run. Compares the working tree with the last commit unless told otherwise. Everything is
 * limited to what the agent has to act on; `codeatlas_review_changes` has the full write-up.
 */
export function verifyEdit(project: string, outDir: string, options: { base?: string; head?: string } = {}): { text: string; review: Review } {
  const range = options.base ? { base: options.base, head: options.head ?? 'HEAD', description: `${options.base} → ${options.head ?? 'HEAD'}` } : suggestRange(project);
  const r = reviewRepo({ dir: project, base: range.base, head: options.head ?? range.head, outDir });
  const s = r.review.summary;
  // Coverage is usually imported at the base commit, so it is judged against the base code.
  const base = makeCtx(r.baseScan.graph, fsSource(r.baseRoot), { evidence: loadEvidence(workDir(project, 'scan')) });
  const head = makeCtx(r.headScan.graph, fsSource(r.headRoot), { history: loadHistory(project, workDir(project, 'scan')).history });
  const lines = [`Compared ${range.description}: ${s.filesChanged} files, +${s.functionsAdded} ~${s.functionsModified} −${s.functionsRemoved} functions, ${s.newFindings} new and ${s.resolvedFindings} fixed findings.`];

  const fresh = [...r.review.newFindings].sort((a, b) => severityRank(a) - severityRank(b));
  if (fresh.length) {
    lines.push('', `New problems (${fresh.length}):`);
    for (const f of fresh.slice(0, 8)) lines.push(`  [${LABEL[findingSeverity(f)]}] ${f.title}  ${at(f)}  (${f.certainty})`);
    if (fresh.length > 8) lines.push(`  … ${fresh.length - 8} more`);
  }
  if (r.review.resolvedFindings.length) lines.push('', `Fixed (${r.review.resolvedFindings.length}): ${r.review.resolvedFindings.slice(0, 3).map((f) => f.title).join('; ')}${r.review.resolvedFindings.length > 3 ? '…' : ''}`);

  const changes = signatureChanges(base, head);
  if (changes.length) {
    lines.push('', `Signature changed. Check every caller (${changes.length}):`);
    for (const c of changes.slice(0, 6)) {
      lines.push(`  ${c.before}  →  ${c.after}   ${c.file}:${c.line}`);
      for (const k of c.callers.slice(0, 6)) lines.push(`    ${k.name}  ${k.file}:${k.line}`);
      if (c.callers.length > 6) lines.push(`    … ${c.callers.length - 6} more callers`);
      if (c.callers.length === 0) lines.push('    no callers found');
    }
    if (changes.length > 6) lines.push(`  … ${changes.length - 6} more`);
  }

  // Files that nearly always change together, where only one side changed: a likely missed dependency the scan cannot see.
  const touched = new Set(r.review.files.map((f) => f.file));
  const missed: string[] = [];
  for (const f of [...touched].sort()) {
    for (const p of changesWith(head, f)) {
      if (!touched.has(p.file) && p.confidence >= 0.5 && p.commits >= 3) missed.push(`  ${p.file}  changes with ${f} in ${Math.round(p.confidence * 100)}% of ${p.commits} commits`);
    }
  }
  if (missed.length) lines.push('', `Usually changed together, but not this time [history] (${missed.length}):`, ...[...new Set(missed)].slice(0, 6));

  // Against the plan the agent recorded (codeatlas_plan), if any: what it changed that nothing in the plan explains.
  const plan = readPlan(project);
  let outOfScope: string[] = [];
  if (plan) {
    const nonTest = [...touched].filter((f) => !isTestPath(f));
    const scope = scopeCheck(head, plan, nonTest);
    outOfScope = scope.unexpected;
    if (scope.unexpected.length) lines.push('', `Outside your plan "${plan.goal.slice(0, 60)}" and its expected footprint (${scope.unexpected.length}):`, ...scope.unexpected.slice(0, 8).map((f) => `  ${f}`));
    if (scope.untouched.length) lines.push('', `Planned but not changed: ${scope.untouched.slice(0, 6).join(', ')}`);
  }

  const serious = r.review.comments.filter((c) => c.severity !== 'info');
  if (serious.length) {
    lines.push('', `Worth a look (${serious.length}):`);
    for (const c of serious.slice(0, 6)) lines.push(`  ${c.title}  ${c.file}:${c.line}`);
    if (serious.length > 6) lines.push(`  … ${serious.length - 6} more`);
  }

  // Changed functions whose previous version no test ran [observed]: the change is not protected by any test.
  if (base.evidence) {
    const modifiedKeys = new Set(r.review.functions.modified.map((f) => `${f.file}|${f.name}`));
    const unrun = base.index.graph.nodes.filter((n) => n.kind === 'function' && n.loc && modifiedKeys.has(`${n.loc.file}|${n.name}`) && observed(base, n).status === 'never-ran');
    if (unrun.length) lines.push('', `Changed code no test ran before your change [observed] (${unrun.length}):`, ...unrun.slice(0, 6).map((n) => `  ${n.name}  ${n.loc!.file}:${n.loc!.startLine}`));
  }

  const changed = [...r.review.functions.added, ...r.review.functions.modified];
  const ids = new Set(changed.map((f) => `${f.file}|${f.name}`));
  const starts = head.index.graph.nodes.filter((n) => n.kind === 'function' && n.loc && ids.has(`${n.loc.file}|${n.name}`));
  const tests = [...testsForNodes(head, starts).keys()].sort();
  const cmds = projectCommands(head.source);
  const run = runTests(cmds, tests.slice(0, 8));
  if (tests.length) lines.push('', `Tests for the changed code (${tests.length}): ${tests.slice(0, 6).join(', ')}${tests.length > 6 ? '…' : ''}`, ...(run ? [`Run: ${run}`] : []));
  else if (starts.length) lines.push('', 'No test calls, imports or is named after the changed code (as far as the scan can see).', ...(cmds.scripts.test ? [`Whole suite: ${cmds.scripts.test}`] : []));

  if (s.filesChanged === 0) return { text: `Compared ${range.description}: nothing changed.`, review: r.review };
  if (!fresh.length && !changes.length && !serious.length && !missed.length && !outOfScope.length) lines.push('', 'No new problems and no signature changes found.');
  const body = lines.join('\n');
  return { text: `${body}\n[~${fmtTokens(estimateTokens(body))} tokens]`, review: r.review };
}
