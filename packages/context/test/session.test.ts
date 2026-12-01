import { describe, expect, it } from 'vitest';
import { SessionMemory } from '../src/index';

const body = Array.from({ length: 12 }, (_, i) => ` ${String(i + 3).padStart(2)} |   const value${i} = compute(input, ${i});`).join('\n');
const code = (a: string) => `fn x  a.ts:1-15\n  1 | function x(input) {\n  2 |   ${a};\n${body}\n 15 | }\nCalls:\n  y`;

describe('session memory', () => {
  it('sends code the first time, then a reference while it is unchanged', () => {
    const m = new SessionMemory();
    expect(m.dedupe(code('a()'), 'read_symbol x')).toBe(code('a()'));
    const again = m.dedupe(code('a()'), 'read_symbol x');
    expect(again).toContain('(lines 1-15 unchanged, already shown in answer 1: read_symbol x)');
    expect(again).not.toContain('compute(input');
    expect(again).toContain('Calls:');
    expect(m.saved).toBeGreaterThan(0);
  });
  it('resends code that changed', () => {
    const m = new SessionMemory();
    m.dedupe(code('a()'), 'q');
    expect(m.dedupe(code('b()'), 'q')).toContain('b();');
  });
  it('keeps code when a reference would not be shorter', () => {
    const m = new SessionMemory();
    const tiny = ' 1 | a\n 2 | b\n 3 | c\n';
    m.dedupe(tiny, 'some tool with a long name and arguments');
    expect(m.dedupe(tiny, 'q')).toBe(tiny);
  });
  it('leaves short snippets (fewer than three lines) alone', () => {
    const m = new SessionMemory();
    const short = ' 1 | a\n 2 | b\n';
    m.dedupe(short, 'q');
    expect(m.dedupe(short, 'q')).toBe(short);
  });
});
