// Circular import that works: each side only uses the other inside functions.
import { CATALOG } from './catalog';

export function describePanel(name: string): string {
  return `${name}: ${CATALOG.length} items`;
}
