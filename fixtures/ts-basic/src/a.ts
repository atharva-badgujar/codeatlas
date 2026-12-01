import { helper } from './b';
import { fmt } from './util';

export function run(): string {
  return fmt(helper());
}
