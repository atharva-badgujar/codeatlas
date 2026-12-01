// Planted: circular import with a.ts (a imports b, b imports a).
import { run } from './a';

export function helper(): number {
  return 1;
}

export function loop(): string {
  return run();
}
