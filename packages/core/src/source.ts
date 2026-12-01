/**
 * Where the text of a scanned project comes from. Detectors, the review and the MCP server all need to show or
 * measure code, and none of them should care whether it sits on disk, in an exported git snapshot or in a test.
 * Files are named by their path relative to the project root, with `/` separators, as in `Loc.file`.
 */
export interface Source {
  /** The file's text without a byte-order mark, or undefined when it cannot be read. */
  text(file: string): string | undefined;
}

/** The file's lines (split on `\n`), or undefined when it cannot be read. */
export function sourceLines(source: Source, file: string): string[] | undefined {
  return source.text(file)?.split('\n');
}

/** A source backed by a plain object. Meant for tests and for callers that already hold the text. */
export function memorySource(files: Record<string, string>): Source {
  return { text: (file) => (Object.hasOwn(files, file) ? files[file] : undefined) };
}
