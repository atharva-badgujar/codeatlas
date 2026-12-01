import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findingSeverity } from '@codeatlas/core';
import { scanRepo } from '../src/index';

const fixture = fileURLToPath(new URL('../../../fixtures/login', import.meta.url));
const expected = JSON.parse(fs.readFileSync(`${fixture}/EXPECTED.json`, 'utf8'));
const { graph, findings } = scanRepo(fixture);
const auth = findings.filter((f) => f.kind === 'auth-issue');

/** 'rule file#where' for what a finding is about. */
const label = (f: (typeof auth)[number]): string => {
  const node = graph.nodes.find((n) => n.id === f.nodeIds[0])!;
  return `${f.rule} ${node.loc?.file ?? node.name}#${node.name}`;
};

describe('scanRepo on fixtures/login', () => {
  it('finds exactly the planted login and access problems', () => {
    const got = auth.filter((f) => f.certainty !== 'possible').map(label).sort();
    expect(got).toEqual(expected.authIssues);
  });

  it('leaves the correct version of the same code alone', () => {
    expect(auth.filter((f) => f.evidence.some((l) => l.file === 'server/safe.js'))).toEqual([]);
  });

  it('does not flag the routes that are public on purpose', () => {
    const named = auth.filter((f) => f.rule === 'unprotected-route').map(label);
    expect(named.join('\n')).not.toMatch(/register|login/);
  });

  it('ranks a confirmed login problem as major', () => {
    const f = auth.find((x) => x.rule === 'unawaited-check')!;
    expect(f.certainty).toBe('certain');
    expect(findingSeverity(f)).toBe('major');
    expect(f.evidence[0]).toMatchObject({ file: 'server/app.js' });
  });

  it('gives every finding its own stable id', () => {
    const ids = findings.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(scanRepo(fixture).findings.map((f) => f.id)).toEqual(ids);
  });
});
