const color = process.stdout.isTTY === true && !process.env.NO_COLOR;
const paint = (code: string) => (s: string): string => (color ? `\x1b[${code}m${s}\x1b[0m` : s);

export const bold = paint('1');
export const dim = paint('2');
export const red = paint('31');
export const green = paint('32');
export const yellow = paint('33');
export const cyan = paint('36');

export const ok = (message: string): void => console.log(`${green('✔')} ${message}`);
export const warn = (message: string): void => console.log(`${yellow('!')} ${message}`);
export const note = (message: string): void => console.log(`  ${dim(message)}`);
export const fail = (message: string): never => {
  console.error(`${red('✖')} ${message}`);
  return process.exit(1);
};

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
export const seconds = (startedMs: number): string => `${((Date.now() - startedMs) / 1000).toFixed(1)}s`;
