/** Lines that ran and lines that did not, per file as written in the report (paths are matched to the project later). */
export interface Coverage {
  format: 'istanbul' | 'lcov' | 'coverage.py';
  files: Map<string, { covered: Set<number>; uncovered: Set<number>; tests?: Map<string, Set<number>> }>;
}

const entry = (cov: Coverage, file: string) => {
  let e = cov.files.get(file);
  if (!e) cov.files.set(file, (e = { covered: new Set(), uncovered: new Set() }));
  return e;
};

/** Istanbul / c8 / nyc / vitest / jest `coverage-final.json`: statements with their hit counts. */
export function parseIstanbul(json: unknown): Coverage {
  const cov: Coverage = { format: 'istanbul', files: new Map() };
  for (const [key, raw] of Object.entries(json as Record<string, { path?: string; statementMap?: Record<string, { start: { line: number }; end: { line: number } }>; s?: Record<string, number> }>)) {
    const e = entry(cov, raw.path ?? key);
    for (const [id, loc] of Object.entries(raw.statementMap ?? {})) {
      const hit = (raw.s?.[id] ?? 0) > 0;
      for (let l = loc.start.line; l <= loc.end.line; l += 1) (hit ? e.covered : e.uncovered).add(l);
    }
  }
  for (const e of cov.files.values()) for (const l of e.covered) e.uncovered.delete(l); // a line with any statement that ran, ran
  return cov;
}

/** LCOV `lcov.info` (c8, nyc, jest, coverage.py `lcov`, gcov…): DA:line,hits records per SF: file. */
export function parseLcov(text: string): Coverage {
  const cov: Coverage = { format: 'lcov', files: new Map() };
  let current: ReturnType<typeof entry> | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) current = entry(cov, line.slice(3));
    else if (line === 'end_of_record') current = undefined;
    else if (current && line.startsWith('DA:')) {
      const [n, hits] = line.slice(3).split(',');
      (Number(hits) > 0 ? current.covered : current.uncovered).add(Number(n));
    }
  }
  return cov;
}

/** coverage.py `coverage json`, with per-test contexts when run with `--show-contexts` (dynamic_context = test_function). */
export function parseCoveragePy(json: unknown): Coverage {
  const cov: Coverage = { format: 'coverage.py', files: new Map() };
  const files = (json as { files?: Record<string, { executed_lines?: number[]; missing_lines?: number[]; contexts?: Record<string, string[]> }> }).files ?? {};
  for (const [file, f] of Object.entries(files)) {
    const e = entry(cov, file);
    for (const l of f.executed_lines ?? []) e.covered.add(l);
    for (const l of f.missing_lines ?? []) e.uncovered.add(l);
    if (f.contexts) {
      const tests = new Map<string, Set<number>>();
      for (const [line, ctxs] of Object.entries(f.contexts)) {
        for (const c of ctxs) {
          if (!c) continue; // the empty context is "not inside a test"
          const name = c.replace(/\|run$/, '');
          tests.set(name, (tests.get(name) ?? new Set()).add(Number(line)));
        }
      }
      if (tests.size) e.tests = tests;
    }
  }
  return cov;
}

/** Picks the parser from the content, so any of the three can be passed without saying which. */
export function parseCoverage(text: string): Coverage {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    const json = JSON.parse(text) as Record<string, unknown>;
    if (json.meta && json.files) return parseCoveragePy(json);
    return parseIstanbul(json);
  }
  if (/^(TN:|SF:)/m.test(text)) return parseLcov(text);
  throw new Error('Not a coverage report codeatlas reads: expected Istanbul/c8 coverage-final.json, lcov.info, or coverage.py JSON.');
}
