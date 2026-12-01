import crypto from 'node:crypto';
import { estimateTokens } from './tokens';

/** A block of numbered code lines inside an answer: `  12 | code`, at least three in a row. */
const BLOCK = /((?:^ *\d+ \| .*\n?){3,})/gm;

const hash = (s: string): string => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

/**
 * Remembers which code an agent has already been shown in this session. A block of numbered lines it has seen before,
 * unchanged, is replaced by a one-line reference; the agent still has it in its context. Code that changed since is
 * sent again in full. Counts the tokens this saves.
 */
export class SessionMemory {
  private readonly seen = new Map<string, { first: string; turn: number }>();
  private turn = 0;
  saved = 0;

  /** `where` names the answer (tool and argument), used in the reference text. */
  dedupe(text: string, where: string): string {
    this.turn += 1;
    return text.replace(BLOCK, (block) => {
      const lines = block.trimEnd().split('\n');
      const first = /^ *(\d+) \|/.exec(lines[0])?.[1];
      const last = /^ *(\d+) \|/.exec(lines[lines.length - 1])?.[1];
      const key = hash(block.trimEnd());
      const before = this.seen.get(key);
      if (!before) {
        this.seen.set(key, { first: where, turn: this.turn });
        return block;
      }
      const ref = `  (lines ${first}-${last} unchanged, already shown in answer ${before.turn}: ${before.first})\n`;
      if (estimateTokens(ref) >= estimateTokens(block)) return block; // a reference must be cheaper than the code
      this.saved += estimateTokens(block) - estimateTokens(ref);
      return ref;
    });
  }
}
