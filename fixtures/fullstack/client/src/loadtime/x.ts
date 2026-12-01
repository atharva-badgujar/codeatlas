// Circular import that breaks: both files need the other's value while loading.
import { B } from './y';

export const A = B + 1;
