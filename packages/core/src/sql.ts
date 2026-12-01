/** What a statement does to a table. */
export type DataOp = 'read' | 'write' | 'delete';

export interface SqlTable {
  table: string;
  op: DataOp;
  /** The table name is built at run time (`${table}`, a placeholder): the name shown is only what is visible. */
  dynamic: boolean;
}

const STARTS = /^\s*\(?\s*(select|with|insert|update|delete|merge|replace|upsert)\b/i;
// Run-time placeholders first, so `${table}` is not read as the identifier `$`.
const NAME = String.raw`(\$\{[^}]*\}|\?|%s|:\w+|(?:[\w$]+|"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\])(?:\s*\.\s*(?:[\w$]+|"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]))*)`;

const clean = (raw: string): { name: string; dynamic: boolean } => {
  const dynamic = /^\$\{|^\?$|^%s$|^:\w+$/.test(raw);
  const last = raw.split('.').pop()!.trim().replace(/^["`[]|["`\]]$/g, '');
  return { name: dynamic ? raw : last.toLowerCase(), dynamic };
};

const SKIP = new Set(['select', 'lateral', 'unnest', 'values', 'dual', 'only', 'set', 'where', 'as', 'on', 'using']);

/**
 * The tables a SQL statement touches and how: FROM and JOIN read, INSERT INTO / UPDATE / MERGE INTO / REPLACE INTO write,
 * DELETE FROM deletes. Text that does not start like a statement gives nothing, so ordinary strings are left alone.
 * CTE names (`WITH x AS`) are not tables. A deliberately small reader, not a full SQL grammar: unusual syntax is missed,
 * never invented.
 */
export function sqlTables(text: string): SqlTable[] {
  if (!STARTS.test(text)) return [];
  const sql = text.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
  const ctes = new Set([...sql.matchAll(/(?:\bwith|,)\s*(?:recursive\s+)?([\w$]+)\s+as\s*\(/gi)].map((m) => m[1].toLowerCase()));
  const out = new Map<string, SqlTable>();
  const add = (raw: string, op: DataOp): void => {
    const { name, dynamic } = clean(raw);
    if (!name || SKIP.has(name) || ctes.has(name) || /^\d/.test(name)) return;
    const key = `${name}|${op}`;
    if (!out.has(key)) out.set(key, { table: name, op, dynamic });
  };
  const re = (head: string) => new RegExp(`${head}\\s+${NAME}`, 'gi');
  for (const m of sql.matchAll(re(String.raw`\binsert\s+(?:ignore\s+|or\s+\w+\s+)?into`))) add(m[1], 'write');
  for (const m of sql.matchAll(re(String.raw`\b(?:merge|replace|upsert)\s+into`))) add(m[1], 'write');
  for (const m of sql.matchAll(re(String.raw`\bupdate(?:\s+only)?`))) add(m[1], 'write');
  for (const m of sql.matchAll(re(String.raw`\bdelete\s+from`))) add(m[1], 'delete');
  // FROM lists can name several tables: `FROM a, b x, c`. DELETE FROM was handled above.
  for (const m of sql.matchAll(new RegExp(String.raw`\b(?<!delete\s)from\s+${NAME}((?:\s*(?:as\s+)?[\w$]*\s*,\s*${NAME})*)`, 'gi'))) {
    add(m[1], 'read');
    for (const extra of (m[2] ?? '').matchAll(new RegExp(String.raw`,\s*${NAME}`, 'g'))) add(extra[1], 'read');
  }
  for (const m of sql.matchAll(re(String.raw`\bjoin`))) add(m[1], 'read');
  return [...out.values()].sort((a, b) => (a.table < b.table ? -1 : a.table > b.table ? 1 : a.op < b.op ? -1 : 1));
}
