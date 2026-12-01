import { describePanel } from './panel';

export const CATALOG = ['a', 'b', 'c'];

export function describeAll(): string[] {
  return CATALOG.map(describePanel);
}
