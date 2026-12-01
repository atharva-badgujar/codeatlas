import {
  isLegacyPath,
  isTestPath,
  type Certainty,
  type Finding,
  type Graph,
  type GraphNode,
  type Loc,
  type Source,
} from '@codeatlas/core';
import { findingId, JS_TOKEN, PY_TOKEN, sourceTexts } from './shared';

/**
 * Login and access problems. Every check reads code the way a reviewer would skim it for a login bug, and says how sure it is:
 * `certain` when the pattern is a bug on its own, `likely` when it is wrong unless the surrounding code does something the
 * check cannot see, `possible` when it is a guess worth a look. Nothing here runs the code.
 */

type Lang = 'js' | 'py';
type Texts = ReturnType<typeof sourceTexts>;

interface Hit {
  index: number;
  end?: number;
  certainty?: Certainty;
}

interface Rule {
  id: string;
  /** `file`: runs over the whole file. `login`: only inside functions that look like a login. */
  scope: 'file' | 'login';
  languages: Lang[];
  certainty: Certainty;
  title: string;
  detail: string;
  find: (text: string, lang: Lang, file: string) => Hit[];
}

// ---- reading code -----------------------------------------------------------------------------------------------

const isComment = (token: string, lang: Lang): boolean =>
  lang === 'py' ? token.startsWith('#') || token.startsWith('"""') || token.startsWith("'''") : token.startsWith('//') || token.startsWith('/*');

/** The same text with comments (and Python docstrings) blanked out, so offsets and line numbers stay the same. */
const maskComments = (text: string, lang: Lang): string =>
  text.replace(new RegExp(lang === 'py' ? PY_TOKEN : JS_TOKEN), (t) => (isComment(t, lang) ? t.replace(/[^\n]/g, ' ') : t));

/** The text inside the parentheses of the call whose "(" is at `open`. */
function balanced(text: string, open: number): { args: string; end: number } | undefined {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')' && (depth -= 1) === 0) return { args: text.slice(open + 1, i), end: i + 1 };
  }
  return undefined;
}

/** Top-level arguments of a call, split on commas that are not inside brackets or quotes. */
function splitArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < args.length; i += 1) {
    const c = args[i];
    if (quote) {
      cur += c;
      if (c === '\\') cur += args[(i += 1)] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
      cur += c;
    } else if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      if ('([{'.includes(c)) depth += 1;
      else if (')]}'.includes(c)) depth -= 1;
      cur += c;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

interface Call {
  index: number;
  end: number;
  /** The matched text up to and including the opening parenthesis, e.g. `app.use(`. */
  callee: string;
  args: string[];
  raw: string;
}

/** Calls matching `callee` (a pattern that ends at the opening parenthesis), with their arguments. */
function calls(text: string, callee: RegExp): Call[] {
  const out: Call[] = [];
  for (const m of text.matchAll(new RegExp(callee.source, 'g'))) {
    const call = balanced(text, m.index! + m[0].length - 1);
    if (call) out.push({ index: m.index!, end: call.end, callee: m[0], args: splitArgs(call.args), raw: call.args });
  }
  return out;
}

/** Code with string contents removed: what is left names variables and calls, not words in a message. */
const withoutStrings = (code: string): string =>
  code
    .replace(/`(?:\\.|[^`\\])*`/g, (m) => [...m.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]).join(' '))
    .replace(/\bf(["'])((?:\\.|(?!\1).)*)\1/gi, (_, __, body: string) => [...body.matchAll(/\{([^{}]*)\}/g)].map((x) => x[1]).join(' '))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');

const near = (text: string, index: number, before: number, after: number): string => text.slice(Math.max(0, index - before), index + after);

// ---- the checks -------------------------------------------------------------------------------------------------

const PASSWORD_WORD = /password|passwd|pwd/i;
const PW_OPERAND = String.raw`[\w$.\[\]'"]*(?:password|passwd|pwd)[\w$.\[\]'"]*`;
const NOT_A_STORED_PASSWORD = /confirm|repeat|retype|again|verify|new|old|current|hash|length|type|empty|min|max|field|name|label|placeholder|show|visible|valid|strength|required|match|error|reset/i;
const HASH_WORD = /hash|bcrypt|argon|scrypt|pbkdf|digest|crypt/i;
const SECRET_NOT_A_VALUE = /(name|path|file|header|label|prop|field|ref|id|url|type|manager|arn|version)$/i;
const ONE_OFF_SCRIPT = /(^|\/)(scripts?|seeds?|migrations?|cli|bin|tools?)\//i;
const LOGGED_PASSWORD = /(?:^|[^A-Za-z0-9])(?:[a-z0-9]+_)*(?:password|passwd|pwd)(?![A-Za-z0-9_])(?!\s*\.length)/i;

const RULES: Rule[] = [
  {
    id: 'unawaited-check',
    scope: 'file',
    languages: ['js'],
    certainty: 'certain',
    title: 'Password check is never awaited',
    detail:
      'The password library returns a promise, and a promise is always truthy, so a condition on it does not test the password: ' +
      'the check passes for any password (or, negated, never fails). Add `await` in front of the call.',
    find(text) {
      const hits: Hit[] = [];
      for (const c of calls(text, /\b(?:bcrypt|bcryptjs|argon2|scrypt)\.(?:compare|verify)\s*\(/)) {
        if (c.args.length > 2 || /=>|\bfunction\b/.test(c.raw)) continue; // a callback does the waiting
        if (/^\s*\.\s*(?:then|catch)\b/.test(text.slice(c.end))) continue;
        if (/(?:\bif|\bwhile|&&|\|\||\?|!)\s*\(?\s*!?\s*$/.test(text.slice(Math.max(0, c.index - 40), c.index))) hits.push({ index: c.index, end: c.end });
      }
      return hits;
    },
  },
  {
    id: 'plain-password-compare',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Password compared as plain text',
    detail:
      'A password is compared to another password value with == or ===. If the stored value is the real password, passwords are kept ' +
      'in the clear; if it is a hash, a plain comparison still leaks timing. Store a salted hash (bcrypt, argon2) and check it with the library\'s compare function.',
    find(text) {
      const hits: Hit[] = [];
      let offset = 0;
      for (const line of text.split('\n')) {
        // Very long lines are data, not logic (and the pattern is quadratic on them).
        for (const m of line.length > 400 ? [] : line.matchAll(new RegExp(`(${PW_OPERAND})\\s*(===?|!==?)\\s*(${PW_OPERAND})`, 'gi'))) {
          const [, left, , right] = m;
          if (/^['"]/.test(left) || /^['"]/.test(right) || NOT_A_STORED_PASSWORD.test(left) || NOT_A_STORED_PASSWORD.test(right)) continue;
          const index = offset + m.index!;
          hits.push({ index, end: index + m[0].length, certainty: HASH_WORD.test(near(text, index, 600, 600)) ? 'possible' : 'likely' });
        }
        offset += line.length + 1;
      }
      return hits;
    },
  },
  {
    id: 'weak-password-hash',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Password hashed with MD5 or SHA-1',
    detail:
      'MD5 and SHA-1 are fast and long broken: a leaked table of such hashes is cracked in minutes. Use bcrypt, argon2 or scrypt, which are slow on purpose and salted.',
    find(text, lang) {
      const re = lang === 'py' ? /\bhashlib\.(?:md5|sha1)\s*\(/g : /\bcreateHash\(\s*['"`](?:md5|sha1)['"`]\s*\)|\bCryptoJS\.(?:MD5|SHA1)\s*\(|\bmd5\s*\(/g;
      return [...text.matchAll(re)].filter((m) => PASSWORD_WORD.test(near(text, m.index!, 200, 200))).map((m) => ({ index: m.index!, end: m.index! + m[0].length }));
    },
  },
  {
    id: 'jwt-unverified',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Token is read without checking its signature',
    detail:
      'Decoding a token only reads it; anyone can write a token that says they are an admin. The signature has to be verified (`verify`, or `decode` with verification left on) before the contents are trusted.',
    find(text, lang) {
      if (lang === 'py') {
        const decodes = calls(text, /\bjwt\.decode\s*\(/);
        const unchecked = (c: { raw: string }) => /verify_signature['"]?\s*:\s*False|\bverify\s*=\s*False/.test(c.raw);
        // Reading a token first and verifying it in a second call is a normal pattern; one unchecked decode alone is not.
        const verifiedElsewhere = decodes.some((c) => !unchecked(c));
        return decodes.filter(unchecked).map((c) => ({ index: c.index, end: c.end, certainty: verifiedElsewhere ? ('possible' as const) : ('certain' as const) }));
      }
      if (/\.verify\s*\(|jwt-decode/.test(text)) return []; // the file also verifies, or decodes in a browser on purpose
      // A file that signs tokens and decodes them is usually reading the token it just made.
      const issuer = /\bjwt\.sign\s*\(/.test(text);
      return calls(text, /\bjwt\.decode\s*\(/).map((c) => ({ index: c.index, end: c.end, ...(issuer ? { certainty: 'possible' as const } : {}) }));
    },
  },
  {
    id: 'jwt-alg-none',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'certain',
    title: 'Tokens accepted with no signature at all',
    detail: 'The allowed algorithms include "none", which means a token with no signature is accepted as genuine. Allow only the algorithm you sign with (for example HS256).',
    find: (text) => [...text.matchAll(/\balgorithms?\s*[:=]\s*\[[^\]]*['"]none['"]/gi)].map((m) => ({ index: m.index!, end: m.index! + m[0].length })),
  },
  {
    id: 'jwt-ignores-expiry',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Expired tokens are accepted',
    detail: 'Token expiry checking is switched off, so a stolen token works forever.',
    find: (text) => [...text.matchAll(/\bignoreExpiration\s*:\s*true|\bverify_exp['"]?\s*:\s*False/g)].map((m) => ({ index: m.index!, end: m.index! + m[0].length })),
  },
  {
    id: 'jwt-no-expiry',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'possible',
    title: 'Tokens are created without an expiry',
    detail: 'The token is signed with no expiry time, so a stolen token never stops working. Add `expiresIn` (or an `exp` claim).',
    find(text, lang) {
      if (lang === 'py' ? /['"]exp['"]/.test(text) : /\bexpiresIn\b|\bexp\s*:/.test(text)) return [];
      return calls(text, lang === 'py' ? /\bjwt\.encode\s*\(/ : /\bjwt\.sign\s*\(/).map((c) => ({ index: c.index, end: c.end }));
    },
  },
  {
    id: 'hardcoded-secret',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Signing secret written into the code',
    detail:
      'The key that signs tokens or sessions is a fixed string in the source (or a fixed fallback when the setting is missing). Anyone who can read the repository can forge a login. Read it from the environment and fail to start if it is not set.',
    find(text) {
      const hits: Hit[] = [];
      const assign = /([\w$]*(?:secret|jwt_?key|signing_?key)[\w$]*)(?:['"]\])?\s*[:=]\s*(?:process\.env\.\w+\s*\|\|\s*|os\.(?:environ\.get|getenv)\(\s*['"]\w+['"]\s*,\s*)?(["'])([^"'\n]{6,})\2/gi;
      for (const m of text.matchAll(assign)) {
        if (SECRET_NOT_A_VALUE.test(m[1]) || /^[A-Z][A-Z0-9_]+$/.test(m[3]) || /^<.*>$|^\$\{/.test(m[3])) continue;
        if (/\s/.test(m[3])) continue; // a sentence is a message ("Enter the client secret."), not a key
        if (text[m.index! - 1] === '.') continue; // `errors.clientSecret = ...`: a field of something else
        hits.push({ index: m.index!, end: m.index! + m[0].length });
      }
      for (const c of calls(text, /\bjwt\.(?:sign|verify|encode|decode)\s*\(/)) {
        if (c.args[1] && /^(["'])[^"'$]+\1$/.test(c.args[1])) hits.push({ index: c.index, end: c.end, certainty: 'certain' });
      }
      return hits;
    },
  },
  {
    id: 'password-logged',
    scope: 'file',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Password written to a log',
    detail: 'The password is passed to a logging call. Logs are kept, copied and read by many people; passwords must never reach them.',
    find: (text, _lang, file) =>
      calls(text, /\b(?:console\.(?:log|info|debug|warn|error)|(?:logger|log|logging)\.\w+|print)\s*\(/)
        .filter((c) => LOGGED_PASSWORD.test(withoutStrings(c.raw)))
        // A setup script that prints the password it just generated is showing it once to the person running it.
        .map((c) => ({ index: c.index, end: c.end, ...(ONE_OFF_SCRIPT.test(file) ? { certainty: 'possible' as const } : {}) })),
  },
  {
    id: 'user-enumeration',
    scope: 'login',
    languages: ['js', 'py'],
    certainty: 'likely',
    title: 'Login tells an attacker which accounts exist',
    detail:
      'The login answers differently for an unknown user and for a wrong password, so anyone can test which emails or usernames have accounts. Give one message for both ("Invalid email or password").',
    find(text) {
      const unknownUser = /(?:user|account|email|username)\s+(?:was\s+)?(?:not\s+found|does(?:n['’]t|\s+not)\s+exist|not\s+registered|unknown)|no\s+(?:such\s+)?(?:user|account)/i.exec(text);
      const wrongPassword = /(?:wrong|incorrect|invalid)\s+password|password\s+(?:is\s+)?(?:wrong|incorrect|invalid|does\s+not\s+match)/i.exec(text);
      return unknownUser && wrongPassword ? [{ index: unknownUser.index }, { index: wrongPassword.index }] : [];
    },
  },
];

// ---- where the checks run -----------------------------------------------------------------------------------------

const words = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
const LOGIN = /(^|[^a-z])(log[ _-]?in|sign[ _-]?in)([^a-z]|$)/;
const LOGINISH = /(^|[^a-z])(log[ _-]?in|sign[ _-]?in|authenticate)([^a-z]|$)/;

const langOf = (file: GraphNode): Lang => (file.language === 'py' || /\.py$/.test(file.name) ? 'py' : 'js');
const lineOf = (text: string, index: number): number => {
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line += 1;
  return line;
};

interface Group {
  rule: Pick<Rule, 'id' | 'title' | 'detail'>;
  owner: GraphNode;
  certainty: Certainty;
  evidence: Loc[];
}

const CERTAINTY_RANK: Record<Certainty, number> = { certain: 0, likely: 1, possible: 2 };

function addHit(groups: Map<string, Group>, rule: Group['rule'], owner: GraphNode, certainty: Certainty, loc: Loc): void {
  const key = `${rule.id}|${owner.id}`;
  const group = groups.get(key) ?? { rule, owner, certainty, evidence: [] };
  if (CERTAINTY_RANK[certainty] < CERTAINTY_RANK[group.certainty]) group.certainty = certainty;
  group.evidence.push(loc);
  groups.set(key, group);
}

function toFindings(groups: Map<string, Group>): Finding[] {
  return [...groups.values()].map(({ rule, owner, certainty, evidence }) => {
    const file = owner.loc?.file ?? owner.name;
    const where = owner.kind === 'file' ? owner.name : owner.name.replace(/\s+(handler|middleware)$/, '');
    const sorted = [...new Map(evidence.map((l) => [`${l.file}:${l.startLine}`, l])).values()].sort((a, b) => a.startLine - b.startLine).slice(0, 12);
    return {
      id: findingId('auth-issue', [owner.id], rule.id),
      kind: 'auth-issue' as const,
      rule: rule.id,
      certainty,
      title: `${rule.title}: ${where}`,
      detail: rule.detail,
      evidence: sorted,
      nodeIds: [owner.id],
      ...(isLegacyPath(file) ? { tags: ['legacy'] } : {}),
    };
  });
}

/** The smallest function in a file that holds a line, else the file itself. */
function ownerAt(functions: GraphNode[], fileNode: GraphNode, line: number): GraphNode {
  let best: GraphNode | undefined;
  for (const f of functions) {
    const l = f.loc!;
    if (l.startLine <= line && l.endLine >= line && (!best || l.endLine - l.startLine < best.loc!.endLine - best.loc!.startLine)) best = f;
  }
  return best ?? fileNode;
}

// Words that mean "this checks who is calling".
const AUTH_WORD = /auth|jwt|passport|protect|guard|login_?required|logged_?in|verify_?token|session|permission|require_?(?:user|role|admin|login)|ensure|current_?user|bearer|api_?key|token/i;
// Stricter, for "applied to everything": session, cookie and CORS middleware are everywhere and block nobody.
const GATE_WORD = /auth|jwt|passport|protect|guard|login_?required|logged_?in|verify_?token|require_?(?:user|role|admin|login)|ensure_?(?:auth|login)|api_?key|bearer/i;
const PUBLIC_PATH = /(^|\/)(log-?in|sign-?in|sign-?up|register|logout|health|healthz|ping|status|webhooks?|callback|oauth|public|auth|token|refresh|forgot|reset|verify|docs|swagger|openapi|metrics|csrf|request-access|resend|accept|invite|error-report|report-error|csp-report|client-error|telemetry|contact|feedback|subscribe|unsubscribe)(\/|$|-)/i;
const SENSITIVE_GET = /(^|\/)(admin|me|account|profile|settings|users?|billing|payments?|invoices?|orders?|private|internal)(\/|$)/i;
// A handler that looks at who is calling (or at a one-time token from a link) does its own check.
const SELF_CHECK = /req\.user|req\.session|request\.user|current_user|\bauthorization\b|get_jwt|session\[|verify_?token|isAuthenticated|\btoken\b|\b40[13]\b/i;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const containerOf = (file: string): string => (file.includes('/') ? file.slice(0, file.indexOf('/')) : '.');

const SCRIPT_EXTENSIONS = ['.js', '.ts', '.mjs', '.cjs', '.jsx', '.tsx'];

/** The project file a relative import such as `./api/grns` names, if it is one of the scanned files. */
function resolveImport(from: string, spec: string, known: Set<string>): string | undefined {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  const base = parts.join('/');
  return [base, ...SCRIPT_EXTENSIONS.map((e) => base + e), ...SCRIPT_EXTENSIONS.map((e) => `${base}/index${e}`)].find((c) => known.has(c));
}

/** Relative imports by the name they are bound to: `const grns = require('./api/grns')`, `import grns from './api/grns'`. */
function importedNames(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+([\w$]+)\s+from\s+['"](\.[^'"]+)['"]/g)) out.set(m[1] ?? m[3], m[2] ?? m[4]);
  return out;
}

interface SharedProtection {
  /** Parts of the project (top-level folders) where one place puts every route behind a login: `app.use(requireAuth)`. */
  containers: Set<string>;
  /** Files whose routes are all behind a login: `router.use(protect)` in that file, or a router mounted behind one. */
  files: Set<string>;
  /** Paths below which every route is behind a login: `app.use('/api/admin', protect, router)`. */
  prefixes: string[];
}

function sharedProtection(graph: Graph, texts: Texts): SharedProtection {
  const shared: SharedProtection = { containers: new Set(), files: new Set(), prefixes: [] };
  const known = new Set(graph.nodes.filter((n) => n.kind === 'file').map((n) => n.name));
  for (const file of graph.nodes) {
    if (file.kind !== 'file' || isTestPath(file.name)) continue;
    const lang = langOf(file);
    const text = maskComments(texts.full(file.name), lang);
    const box = containerOf(file.name);
    const wholeApp = (receiver: string | undefined): void => void (/^(app|server)$/.test(receiver ?? '') ? shared.containers.add(box) : shared.files.add(file.name));
    if (lang === 'js') {
      const names = importedNames(text);
      for (const c of calls(text, /[\w$]+\.use\s*\(/)) {
        const plain = c.args.map(withoutStrings);
        const path = /^(["'`])(\/[^"'`]*)\1$/.exec(c.args[0] ?? '');
        const gates = plain.slice(path ? 1 : 0);
        if (!gates.some((a) => GATE_WORD.test(a))) continue;
        if (path) shared.prefixes.push(path[2]);
        else wholeApp(/([\w$]+)\.use/.exec(c.callee)?.[1]);
        // The router mounted behind the check: a `require('./x')` in the call, or a name imported from another file.
        for (const arg of c.args.slice(path ? 1 : 0)) {
          const spec = /require\(\s*['"](\.[^'"]+)['"]\s*\)/.exec(arg)?.[1] ?? names.get(arg);
          const target = spec ? resolveImport(file.name, spec, known) : undefined;
          if (target) shared.files.add(target);
        }
      }
    } else {
      for (const m of text.matchAll(/(\w+)\.before_request/g)) if (GATE_WORD.test(withoutStrings(text))) wholeApp(m[1]);
      for (const c of calls(text, /\b(?:APIRouter|FastAPI|include_router)\s*\(/)) {
        if (/\bdependencies\s*=/.test(c.raw) && GATE_WORD.test(withoutStrings(c.raw))) {
          if (/APIRouter/.test(c.callee)) shared.files.add(file.name);
          else shared.containers.add(box);
        }
      }
    }
  }
  return shared;
}

/** Routes with no login check when the code around them checks one. */
function detectUnprotectedRoutes(graph: Graph, texts: Texts): Finding[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const targets = new Map<string, GraphNode[]>();
  for (const e of graph.edges) {
    const to = byId.get(e.to);
    if (e.kind === 'handles' && to) targets.set(e.from, [...(targets.get(e.from) ?? []), to]);
  }
  const shared = sharedProtection(graph, texts);
  const routes = graph.nodes.filter((n) => n.kind === 'route' && n.loc && !isTestPath(n.loc.file) && typeof n.meta?.path === 'string');

  const isProtected = (route: GraphNode): boolean => {
    const loc = route.loc!;
    const path = String(route.meta!.path);
    if (shared.containers.has(containerOf(loc.file)) || shared.files.has(loc.file) || shared.prefixes.some((p) => path === p || path.startsWith(`${p.replace(/\/$/, '')}/`))) return true;
    const handlers = targets.get(route.id) ?? [];
    if (handlers.some((h) => SELF_CHECK.test(maskComments(texts.functionText(h), h.language === 'py' ? 'py' : 'js')))) return true;
    if (route.language === 'py') {
      return handlers.some((h) => {
        const listed = h.meta?.decorators;
        const decorators = Array.isArray(listed) ? listed : [];
        if (decorators.some((d) => !/^\w+\.(?:get|post|put|patch|delete|route|api_route)\b/.test(d) && AUTH_WORD.test(withoutStrings(d)))) return true;
        const lines = texts.full(h.loc!.file).split('\n').slice(h.loc!.startLine - 1, h.loc!.startLine + 14);
        const end = lines.findIndex((l) => /\)\s*(?:->[^:]*)?:\s*$/.test(l));
        const signature = withoutStrings(lines.slice(0, end === -1 ? lines.length : end + 1).join('\n'));
        return [...signature.matchAll(/(?:Depends|Security)\s*\(([^)]*)\)/g)].some((m) => AUTH_WORD.test(m[1]) || /current|user|admin/i.test(m[1]));
      });
    }
    // Express and friends: whatever sits between the path and the handler. Cut where the inline handler starts.
    const code = maskComments(texts.full(loc.file).split('\n').slice(loc.startLine - 1, loc.endLine).join('\n'), 'js');
    const head = code.split(/=>|\bfunction\b/)[0];
    return AUTH_WORD.test(withoutStrings(head));
  };

  const perBox = new Map<string, { write: GraphNode[]; protectedWrite: number }>();
  const decided = new Map<string, boolean>();
  for (const r of routes) {
    const method = String(r.meta!.method);
    const box = containerOf(r.loc!.file);
    const stats = perBox.get(box) ?? { write: [], protectedWrite: 0 };
    perBox.set(box, stats);
    const guarded = isProtected(r);
    decided.set(r.id, guarded);
    if (WRITE.has(method) && !PUBLIC_PATH.test(String(r.meta!.path))) {
      stats.write.push(r);
      if (guarded) stats.protectedWrite += 1;
    }
  }

  const groups = new Map<string, Group>();
  for (const r of routes) {
    const box = containerOf(r.loc!.file);
    const stats = perBox.get(box)!;
    const method = String(r.meta!.method);
    const path = String(r.meta!.path);
    if (decided.get(r.id) || stats.protectedWrite === 0 || PUBLIC_PATH.test(path)) continue; // no login anywhere: nothing to compare with
    const write = WRITE.has(method);
    if (!write && !(method === 'GET' && SENSITIVE_GET.test(path))) continue;
    const certainty: Certainty = write && stats.protectedWrite / stats.write.length >= 0.5 ? 'likely' : 'possible';
    addHit(
      groups,
      {
        id: 'unprotected-route',
        title: 'Route with no login check',
        detail:
          `${stats.protectedWrite} of ${stats.write.length} routes that change data in ${box === '.' ? 'the project' : box} check who is calling, but this one does not, ` +
          'so anyone who can reach the server can use it. If it is meant to be public, ignore this; if not, put the same login check in front of it. ' +
          'Found by looking at what sits between the route and its handler, so a check done somewhere the tool cannot follow is missed.',
      },
      r,
      certainty,
      r.loc!,
    );
  }
  return toFindings(groups);
}

/** A login that takes the password in the URL, which ends up in browser history, proxy logs and referrers. */
function detectLoginOverGet(graph: Graph, texts: Texts): Finding[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const groups = new Map<string, Group>();
  for (const route of graph.nodes) {
    if (route.kind !== 'route' || !route.loc || isTestPath(route.loc.file) || route.meta?.method !== 'GET' || !LOGIN.test(words(String(route.meta.path)))) continue;
    for (const e of graph.edges) {
      const handler = e.kind === 'handles' && e.from === route.id ? byId.get(e.to) : undefined;
      if (handler && PASSWORD_WORD.test(maskComments(texts.functionText(handler), handler.language === 'py' ? 'py' : 'js'))) {
        addHit(
          groups,
          {
            id: 'login-over-get',
            title: 'Login sent in the URL',
            detail:
              'A GET request is used to log in with a password. URLs are saved in browser history, server logs and proxies, so the password ends up in all of them. Use POST and put the credentials in the request body.',
          },
          route,
          'likely',
          route.loc,
        );
      }
    }
  }
  return toFindings(groups);
}

/** Runs every login and access check over the scanned code. */
export function detectAuthIssues(graph: Graph, source: Source): Finding[] {
  const texts = sourceTexts(source);
  const groups = new Map<string, Group>();
  const functionsIn = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) if (n.kind === 'function' && n.loc) functionsIn.set(n.loc.file, [...(functionsIn.get(n.loc.file) ?? []), n]);

  for (const file of graph.nodes) {
    if (file.kind !== 'file' || isTestPath(file.name)) continue;
    const lang = langOf(file);
    const text = maskComments(texts.full(file.name), lang);
    if (!text) continue;
    const functions = functionsIn.get(file.name) ?? [];
    for (const rule of RULES) {
      if (!rule.languages.includes(lang)) continue;
      if (rule.scope === 'file') {
        for (const hit of rule.find(text, lang, file.name)) {
          const line = lineOf(text, hit.index);
          const endLine = hit.end === undefined ? line : lineOf(text, hit.end);
          addHit(groups, rule, ownerAt(functions, file, line), hit.certainty ?? rule.certainty, { file: file.name, startLine: line, endLine });
        }
      } else {
        for (const fn of functions) {
          if (!LOGINISH.test(words(fn.name))) continue;
          const body = maskComments(texts.functionText(fn), lang);
          for (const hit of rule.find(body, lang, file.name)) {
            const line = fn.loc!.startLine + lineOf(body, hit.index) - 1;
            addHit(groups, rule, fn, hit.certainty ?? rule.certainty, { file: file.name, startLine: line, endLine: line });
          }
        }
      }
    }
  }

  return [...toFindings(groups), ...detectLoginOverGet(graph, texts), ...detectUnprotectedRoutes(graph, texts)];
}
