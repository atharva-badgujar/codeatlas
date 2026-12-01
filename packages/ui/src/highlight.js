const JS_KEYWORDS = new Set(
  'abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while with yield'.split(' '),
);
const PY_KEYWORDS = new Set(
  'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield'.split(' '),
);

export const languageOf = (file) => (/\.py$/.test(file) ? 'py' : 'js');

/**
 * Light syntax colouring, one array of `{ t: text, c: class|null }` tokens per line.
 * Carries block-comment and triple-quote state across lines. Not a parser: good enough to read code.
 */
export function highlightLines(lines, lang) {
  const keywords = lang === 'py' ? PY_KEYWORDS : JS_KEYWORDS;
  let block = false;
  let triple = null;
  return lines.map((line) => {
    const tokens = [];
    const push = (t, c) => t && tokens.push({ t, c });
    const n = line.length;
    let i = 0;
    while (i < n) {
      if (block) {
        const end = line.indexOf('*/', i);
        if (end < 0) { push(line.slice(i), 'cm'); i = n; } else { push(line.slice(i, end + 2), 'cm'); i = end + 2; block = false; }
        continue;
      }
      if (triple) {
        const end = line.indexOf(triple, i);
        if (end < 0) { push(line.slice(i), 'st'); i = n; } else { push(line.slice(i, end + 3), 'st'); i = end + 3; triple = null; }
        continue;
      }
      const ch = line[i];
      if (lang === 'py' && ch === '#') { push(line.slice(i), 'cm'); i = n; continue; }
      if (lang !== 'py' && ch === '/' && line[i + 1] === '/') { push(line.slice(i), 'cm'); i = n; continue; }
      if (lang !== 'py' && ch === '/' && line[i + 1] === '*') { push('/*', 'cm'); i += 2; block = true; continue; }
      if (lang === 'py' && (line.startsWith('"""', i) || line.startsWith("'''", i))) { triple = line.slice(i, i + 3); push(triple, 'st'); i += 3; continue; }
      if (ch === '"' || ch === "'" || (ch === '`' && lang !== 'py')) {
        let j = i + 1;
        while (j < n && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
        push(line.slice(i, Math.min(j + 1, n)), 'st');
        i = Math.min(j + 1, n);
        continue;
      }
      if (ch >= '0' && ch <= '9') {
        const m = /^\d[\d_.]*(?:e[+-]?\d+)?/i.exec(line.slice(i));
        push(m[0], 'nu');
        i += m[0].length;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        const w = /^[A-Za-z_$][\w$]*/.exec(line.slice(i))[0];
        push(w, keywords.has(w) ? 'kw' : line[i + w.length] === '(' ? 'fn' : null);
        i += w.length;
        continue;
      }
      push(ch, null);
      i += 1;
    }
    return tokens;
  });
}
