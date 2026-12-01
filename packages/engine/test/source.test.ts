import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memorySource, sourceLines } from '@codeatlas/core';
import { fsSource } from '../src/index';

describe('fsSource', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-source-'));
    fs.mkdirSync(path.join(dir, 'project', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'project', 'src', 'a.js'), '﻿line1\nline2\n');
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside the project');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads a file below the root and drops the byte-order mark', () => {
    const source = fsSource(path.join(dir, 'project'));
    expect(source.text('src/a.js')).toBe('line1\nline2\n');
    expect(sourceLines(source, 'src/a.js')).toEqual(['line1', 'line2', '']);
  });

  it('returns undefined for missing files', () => {
    expect(fsSource(path.join(dir, 'project')).text('src/none.js')).toBeUndefined();
  });

  it('refuses paths that climb out of the root', () => {
    const source = fsSource(path.join(dir, 'project'));
    expect(source.text('../secret.txt')).toBeUndefined();
    expect(source.text(path.join(dir, 'secret.txt'))).toBeUndefined();
  });
});

describe('memorySource', () => {
  it('serves only the files it was given', () => {
    const source = memorySource({ 'a.js': 'x' });
    expect(source.text('a.js')).toBe('x');
    expect(source.text('b.js')).toBeUndefined();
    expect(source.text('toString')).toBeUndefined();
  });
});
