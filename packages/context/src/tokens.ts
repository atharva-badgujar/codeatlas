/**
 * A rough token count: code averages about 3.6 characters per token across the common tokenizers. It is an estimate for
 * budgeting and for the "tokens saved" line, never an exact count, and every place that shows it says so with a `~`.
 */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3.6);

/** 1234 -> "1.2k", 800 -> "800". */
export const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));
