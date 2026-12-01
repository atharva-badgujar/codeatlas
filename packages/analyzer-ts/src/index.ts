import fs from 'node:fs';
import path from 'node:path';
import { Node, Project, SyntaxKind, ts, type CallExpression, type ImportDeclaration, type SourceFile } from 'ts-morph';
import { dataDetector, declaredDependencies, taggedSql, type DataHit } from './data';
import {
  isIgnoredDirName,
  looksGenerated,
  endpointId,
  fileId,
  functionId,
  isLocalHost,
  normalizeUrlPath,
  routeId,
  unknownId,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Language,
  type Loc, entityId } from '@codeatlas/core';

const SOURCE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs}';
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const CLIENT_RECEIVER = /^(axios|api|http|client|apiClient|request|instance)$/i;

/**
 * Names a function-like declaration, or returns undefined if `n` is not one.
 * Covers function declarations, class/object methods and `const f = () => {}`.
 * Not covered yet: class property arrows, `module.exports.x = function`, constructors.
 */
function describeFunction(n: Node): string | undefined {
  if (Node.isFunctionDeclaration(n)) return n.getName();
  if (Node.isMethodDeclaration(n)) {
    const parent = n.getParent();
    const owner = Node.isClassDeclaration(parent) ? parent.getName() : undefined;
    return owner ? `${owner}.${n.getName()}` : n.getName();
  }
  if (Node.isVariableDeclaration(n)) {
    const init = n.getInitializer();
    if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) return n.getName();
  }
  return undefined;
}

const isInlineFunction = (n: Node): boolean => Node.isArrowFunction(n) || Node.isFunctionExpression(n);

/** Inline handlers in a route argument: the function itself, or one wrapped like `catchAsync(async (req, res) => {})`. */
function handlerFunctions(arg: Node): Node[] {
  if (isInlineFunction(arg)) return [arg];
  if (Node.isCallExpression(arg)) return arg.getArguments().filter(isInlineFunction);
  return [];
}

/** `a.b(c).d` -> `a`: the identifier a call chain starts from. */
function chainRoot(n: Node): Node {
  let cur = n;
  while (
    Node.isPropertyAccessExpression(cur) ||
    Node.isElementAccessExpression(cur) ||
    Node.isCallExpression(cur) ||
    Node.isNonNullExpression(cur) ||
    Node.isParenthesizedExpression(cur) ||
    Node.isAwaitExpression(cur)
  ) {
    cur = cur.getExpression();
  }
  return cur;
}

/**
 * True when the call chain starts from a binding imported (or required) from a package outside the
 * project, e.g. `fs.readFileSync()` or `path.join()`. Those are library calls, not unresolved code,
 * even when their type definitions are not loaded.
 */
function startsFromExternalPackage(callee: Node): boolean {
  const root = chainRoot(callee);
  if (!Node.isIdentifier(root)) return false;
  const decl = root.getSymbol()?.getDeclarations()[0];
  if (!decl) return false;
  if (Node.isImportSpecifier(decl) || Node.isImportClause(decl) || Node.isNamespaceImport(decl)) {
    const imp = decl.getFirstAncestor((a) => Node.isImportDeclaration(a));
    if (!imp || !Node.isImportDeclaration(imp)) return false;
    return !imp.getModuleSpecifierValue().startsWith('.') && !imp.getModuleSpecifierSourceFile();
  }
  const init = Node.isVariableDeclaration(decl)
    ? decl.getInitializer()
    : Node.isBindingElement(decl)
      ? decl.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getInitializer()
      : undefined;
  if (init && Node.isCallExpression(init) && init.getExpression().getText() === 'require') {
    const arg = init.getArguments()[0];
    return Boolean(arg && Node.isStringLiteral(arg) && !arg.getLiteralText().startsWith('.'));
  }
  return false;
}

/** Text of a URL expression: literals kept, `${...}` and non-literal operands become `:param`. */
function urlText(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return n.getLiteralText();
  if (Node.isTemplateExpression(n)) {
    let out = n.getHead().getLiteralText();
    n.getTemplateSpans().forEach((span, i) => {
      // A leading expression is almost always a base URL (`${API}/x`), not a path segment.
      out += i === 0 && out === '' ? '' : ':param';
      out += span.getLiteral().getLiteralText();
    });
    return out;
  }
  if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const left = urlText(n.getLeft());
    const right = urlText(n.getRight());
    if (left === undefined && right === undefined) return undefined;
    // A non-literal leading operand is a base URL; a non-literal later operand is a path segment.
    return (left ?? '') + (right ?? ':param');
  }
  return undefined;
}

/**
 * Host of an absolute URL (`https://api.example.com/x`). A leading `${base}` or `base + '/x'` is followed to the
 * constant it was declared with, so `const server = 'https://accounts.zoho.com'; fetch(`${server}/token`)` is recognised.
 */
function absoluteHost(n: Node | undefined, depth = 0): string | undefined {
  if (!n || depth > 3) return undefined;
  let head: string | undefined;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) head = n.getLiteralText();
  else if (Node.isTemplateExpression(n)) {
    head = n.getHead().getLiteralText();
    if (head === '') return absoluteHost(n.getTemplateSpans()[0]?.getExpression(), depth + 1);
  } else if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    return absoluteHost(n.getLeft(), depth + 1);
  } else if (Node.isParenthesizedExpression(n)) {
    return absoluteHost(n.getExpression(), depth + 1);
  } else if (Node.isIdentifier(n)) {
    const decl = n.getSymbol()?.getValueDeclaration();
    return decl && Node.isVariableDeclaration(decl) ? absoluteHost(decl.getInitializer(), depth + 1) : undefined;
  }
  const m = head ? /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(head) : undefined;
  return m?.[1];
}

const FUNCTION_LIKE = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration, SyntaxKind.FunctionExpression, SyntaxKind.ArrowFunction, SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor, SyntaxKind.GetAccessor, SyntaxKind.SetAccessor,
]);

/**
 * True when nothing the import brings in is used while the file loads: every use sits inside a function body,
 * an instance property initialiser or a type. Two files that import each other this way still work, because by
 * the time any function runs both have finished loading.
 */
function importIsDeferred(decl: ImportDeclaration, usesByName: Map<string, Node[]>): boolean {
  if (decl.isTypeOnly()) return true;
  const names = [decl.getDefaultImport()?.getText(), decl.getNamespaceImport()?.getText(), ...decl.getNamedImports().map((i) => (i.getAliasNode() ?? i.getNameNode()).getText())].filter((x): x is string => Boolean(x));
  if (names.length === 0) return false; // `import './x'` runs x for its side effects, right now
  for (const name of names) {
    for (const use of usesByName.get(name) ?? []) {
      const parent = use.getParent();
      if (!parent || Node.isImportSpecifier(parent) || Node.isImportClause(parent) || Node.isNamespaceImport(parent)) continue;
      let deferred = false;
      for (const a of use.getAncestors()) {
        if (Node.isExpressionWithTypeArguments(a)) {
          // `class A extends B` needs B right now; `implements B` and `interface A extends B` are only types.
          const heritage = a.getParent();
          const runtime = Node.isHeritageClause(heritage) && heritage.getToken() === SyntaxKind.ExtendsKeyword && Node.isClassLikeDeclarationBase(heritage.getParent());
          if (runtime) break;
          deferred = true;
          break;
        }
        if (Node.isTypeNode(a) || Node.isInterfaceDeclaration(a) || Node.isTypeAliasDeclaration(a)) { deferred = true; break; }
        if (FUNCTION_LIKE.has(a.getKind())) { deferred = true; break; }
        if (Node.isPropertyDeclaration(a) && !a.isStatic()) { deferred = true; break; }
        if (Node.isExportSpecifier(a) || Node.isExportDeclaration(a)) break; // re-export: evaluated on load
      }
      if (!deferred) return false;
    }
  }
  return true;
}

const joinPath = (a: string, b: string): string => {
  const out = `/${a}/${b}`.replace(/\/+/g, '/');
  return out.length > 1 ? out.replace(/\/$/, '') : out;
};

const methodOf = (opts: Node | undefined): string => {
  if (opts && Node.isObjectLiteralExpression(opts)) {
    const prop = opts.getProperty('method');
    if (prop && Node.isPropertyAssignment(prop)) {
      const init = prop.getInitializer();
      if (init && (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init))) {
        return init.getLiteralText().toUpperCase();
      }
    }
  }
  return 'GET';
};

interface RouteSite {
  call: CallExpression;
  id: string;
  sf: SourceFile;
}

/**
 * Builds a deterministic import + call graph for the TS/JS files under `rootDir`.
 * Read-only: nothing is written into the scanned directory.
 * Edges resolved by the TypeScript checker are `exact`. Calls the checker cannot resolve,
 * or that land on an in-project symbol we do not model (e.g. interface methods), are kept as
 * `heuristic` edges to an `unknown:` node so the gap stays visible.
 * Also recognises Express routes (`router.get('/x', handler)`) and client calls
 * (`fetch('/x')`, `axios.get('/x')`) so layers can be linked later.
 */
export interface AnalyzeTsOptions {
  /** Paths (relative to the root) to analyse, e.g. from `git ls-files`. Default: every source file below the root. */
  files?: string[];
  /** Called for each file left out because it looks minified or generated. */
  onSkip?: (relPath: string) => void;
}


const BRANCHES = new Set([
  SyntaxKind.IfStatement, SyntaxKind.ConditionalExpression, SyntaxKind.ForStatement, SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement, SyntaxKind.DoStatement, SyntaxKind.CaseClause, SyntaxKind.CatchClause,
]);
const LOGICAL = new Set([SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken]);

/** McCabe cyclomatic complexity: 1 + decision points in the function's own body (nested functions count separately). */
function complexity(fn: Node): number {
  let count = 1;
  fn.forEachDescendant((d, traversal) => {
    if (d !== fn && (Node.isFunctionDeclaration(d) || Node.isFunctionExpression(d) || Node.isArrowFunction(d) || Node.isMethodDeclaration(d) || Node.isClassDeclaration(d))) {
      traversal.skip();
      return;
    }
    if (BRANCHES.has(d.getKind())) count += 1;
    else if (Node.isBinaryExpression(d) && LOGICAL.has(d.getOperatorToken().getKind())) count += 1;
  });
  return count;
}

/** First sentence of the JSDoc or line comments just above a declaration (or above its `const x =` statement). */
function docOf(fn: Node): string | undefined {
  const holder = Node.isVariableDeclaration(fn) ? fn.getVariableStatement() ?? fn : fn;
  const text = holder.getLeadingCommentRanges().map((c) => c.getText()).join('\n');
  if (!text) return undefined;
  const one = text
    .replace(/\/\*\*?|\*\/|^\s*\*\s?|^\s*\/\/\s?/gm, ' ')
    .replace(/@\w+[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!one) return undefined;
  const end = one.indexOf('. ');
  const first = end === -1 ? one : one.slice(0, end + 1);
  return first.length > 160 ? `${first.slice(0, 157)}...` : first;
}


const BUILD_DIRS = new Set(['dist', 'distribution', 'build', 'lib', 'out', 'esm', 'cjs', 'es', 'module']);
const SOURCE_DIRS = ['src', 'source', 'lib'];

/**
 * Import paths for the project's own packages, by name, pointing at their source: a library's tests import it by
 * its package name (`import ky from 'ky'`), and monorepo packages import each other by name; package.json points those
 * names at build output that a checkout does not contain. Each `package.json` in the scan maps its name (and `name/*`)
 * to the source file its entry point is built from. Absolute targets, so they work with or without a tsconfig.
 */
export function ownPackagePaths(root: string, files: string[]): Record<string, string[]> {
  const scanned = new Set(files);
  const out: Record<string, string[]> = {};
  for (const pj of files.filter((f) => f === 'package.json' || f.endsWith('/package.json')).sort()) {
    let pkg: { name?: string; main?: string; module?: string; exports?: unknown };
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(root, pj), 'utf8'));
    } catch {
      continue;
    }
    if (!pkg.name) continue;
    const dir = path.posix.dirname(pj) === '.' ? '' : path.posix.dirname(pj);
    const exp = pkg.exports;
    const fromExports = (e: unknown): string | undefined => {
      if (typeof e === 'string') return e;
      if (e && typeof e === 'object') {
        const o = e as Record<string, unknown>;
        return fromExports(o['.'] ?? o.import ?? o.default ?? o.require ?? o.node ?? o.types);
      }
      return undefined;
    };
    const entry = fromExports(exp) ?? pkg.module ?? pkg.main ?? 'index.js';
    const toSource = (p: string): string | undefined => {
      const rel = path.posix.normalize(path.posix.join(dir, p.replace(/^\.\//, '')));
      const stems = [rel.replace(/\.(c|m)?jsx?$|\.d\.ts$/, '')];
      const parts = path.posix.relative(dir || '.', rel).split('/');
      if (BUILD_DIRS.has(parts[0])) for (const s of SOURCE_DIRS) stems.push(path.posix.join(dir, s, ...parts.slice(1)).replace(/\.(c|m)?jsx?$|\.d\.ts$/, ''));
      for (const stem of stems) for (const ext of ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '/index.ts', '/index.js']) if (scanned.has(stem + ext)) return stem + ext;
      return undefined;
    };
    const main = toSource(entry);
    if (main) out[pkg.name] = [path.join(root, main)];
    const srcDir = SOURCE_DIRS.map((s) => path.posix.join(dir, s)).find((d) => files.some((f) => f.startsWith(`${d}/`)));
    if (srcDir) out[`${pkg.name}/*`] = [path.join(root, srcDir, '*')];
  }
  return out;
}

export function analyzeTs(rootDir: string, options: AnalyzeTsOptions = {}): Graph {
  const root = path.resolve(rootDir);
  const tsconfig = path.join(root, 'tsconfig.json');
  const project = new Project({
    ...(fs.existsSync(tsconfig)
      ? { tsConfigFilePath: tsconfig, skipAddingFilesFromTsConfig: true }
      : {}),
    compilerOptions: { allowJs: true, checkJs: false, noEmit: true, jsx: ts.JsxEmit.Preserve },
  });
  const own = options.files ? ownPackagePaths(root, options.files) : {};
  if (Object.keys(own).length) {
    const current = project.compilerOptions.get();
    // The project's own aliases win; ours only fill in package names it does not map.
    project.compilerOptions.set({ paths: { ...own, ...(current.paths ?? {}) }, ...(current.baseUrl ? {} : ({ pathsBasePath: root } as object)) });
  }
  if (options.files) {
    // An explicit list (usually the project's own `git ls-files`) is the truth: .gitignore is respected for free.
    for (const rel of options.files) {
      const abs = path.join(root, rel);
      if (SOURCE_EXT.test(rel) && !rel.endsWith('.d.ts') && !path.dirname(rel).split(path.sep).some(isIgnoredDirName) && fs.existsSync(abs)) {
        project.addSourceFileAtPath(abs);
      }
    }
  } else {
    project.addSourceFilesAtPaths([
      path.join(root, SOURCE_GLOB),
      `!${path.join(root, '**', 'node_modules', '**')}`,
      `!${path.join(root, '**', '{dist,build,out,coverage,.next,.nuxt,vendor,target}', '**')}`,
      `!${path.join(root, '**', '*-{dist,build}', '**')}`,
      `!${path.join(root, '**', '{dist,build}-*', '**')}`,
      `!${path.join(root, '**/*.d.ts')}`,
    ]);
  }

  const inRoot = (sf: SourceFile): boolean => {
    const p = sf.getFilePath();
    // Judge only the path below the scan root: a root that itself sits under e.g. `build/` is fine.
    return (
      p.startsWith(root + path.sep) &&
      !path.relative(root, p).split(path.sep).slice(0, -1).some(isIgnoredDirName)
    );
  };
  const rel = (sf: SourceFile): string => path.relative(root, sf.getFilePath()).split(path.sep).join('/');
  const loc = (sf: SourceFile, n: Node): Loc => ({
    file: rel(sf),
    startLine: n.getStartLineNumber(),
    endLine: n.getEndLineNumber(),
  });
  const langOf = (sf: SourceFile): Language => (/\.tsx?$/.test(sf.getFilePath()) ? 'ts' : 'js');

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  /** 0 = used while loading, 1 = imported at the top but only used inside functions, 2 = imported inside a function. */
  const loadRank = (label: string | undefined): number => (label === 'lazy' ? 2 : label === 'deferred' ? 1 : 0);
  const addEdge = (e: GraphEdge): void => {
    // A function can read and write the same table: for data edges the operation is part of the identity.
    const key = `${e.kind}|${e.from}|${e.to}${e.kind === 'data' ? `|${e.label ?? ''}` : ''}`;
    const existing = edges.get(key);
    if (!existing) edges.set(key, e);
    else if (loadRank(e.label) < loadRank(existing.label)) edges.set(key, e); // also imported in a stronger way elsewhere
  };
  const addUnknown = (text: string): string => {
    const id = unknownId(text.length > 80 ? `${text.slice(0, 80)}...` : text);
    if (!nodes.has(id)) nodes.set(id, { id, kind: 'unknown', name: id.slice('unknown:'.length) });
    return id;
  };

  // Generated files stay out of the graph entirely, so nothing can be "found" in them.
  const generated = project.getSourceFiles().filter(inRoot).filter((sf) => looksGenerated(sf.getFullText(), rel(sf)));
  for (const sf of generated) {
    options.onSkip?.(rel(sf));
    project.removeSourceFile(sf);
  }
  const files = project.getSourceFiles().filter(inRoot);
  const fnIds = new Map<Node, string>();
  const routeSites: RouteSite[] = [];
  const routeCalls = new Set<Node>();
  const usesExpress = new Map<SourceFile, boolean>();

  const expressRoute = (call: CallExpression, sf: SourceFile): { method: string; routePath: string } | undefined => {
    if (!usesExpress.get(sf)) return undefined;
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || !ROUTE_METHODS.has(callee.getName())) return undefined;
    const args = call.getArguments();
    if (args.length < 2) return undefined;
    const first = args[0];
    if (!(Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))) return undefined;
    const text = first.getLiteralText();
    if (!text.startsWith('/') && text !== '*') return undefined;
    if (Node.isObjectLiteralExpression(args[args.length - 1])) return undefined;
    return { method: callee.getName().toUpperCase(), routePath: text };
  };

  // Pass 1: file, function and route nodes.
  for (const sf of files) {
    const r = rel(sf);
    const lang = langOf(sf);
    nodes.set(fileId(r), { id: fileId(r), kind: 'file', name: r, language: lang, meta: { lines: sf.getEndLineNumber() } });
    usesExpress.set(sf, /['"`]express['"`]/.test(sf.getFullText()));
    const text = sf.getFullText();
    const rawHttp = /createServer\s*\(/.test(text) && /['"`](node:)?https?['"`]/.test(text);
    sf.forEachDescendant((n) => {
      // Plain node:http routing: `url.pathname === '/api/x'` registers a route for any method.
      if (rawHttp && Node.isBinaryExpression(n)) {
        const op = n.getOperatorToken().getKind();
        if (op === SyntaxKind.EqualsEqualsEqualsToken || op === SyntaxKind.EqualsEqualsToken) {
          const sides = [n.getLeft(), n.getRight()];
          const lit = sides.find((s) => Node.isStringLiteral(s) || Node.isNoSubstitutionTemplateLiteral(s));
          const other = sides.find((s) => s !== lit);
          const value = lit && (Node.isStringLiteral(lit) || Node.isNoSubstitutionTemplateLiteral(lit)) ? lit.getLiteralText() : '';
          if (lit && other && value.startsWith('/') && /pathname|url|path/i.test(other.getText())) {
            const id = routeId(r, n.getStartLineNumber(), 'ALL', value);
            nodes.set(id, {
              id,
              kind: 'route',
              name: `ALL ${value}`,
              loc: loc(sf, n),
              language: lang,
              meta: { method: 'ALL', path: value },
            });
          }
        }
        return;
      }
      const name = describeFunction(n);
      if (name) {
        const id = functionId(r, name, n.getStartLineNumber());
        fnIds.set(n, id);
        const exported =
          (Node.isFunctionDeclaration(n) && n.isExported()) ||
          (Node.isVariableDeclaration(n) && Boolean(n.getVariableStatement()?.isExported()));
        nodes.set(id, {
          id,
          kind: 'function',
          name,
          loc: loc(sf, n),
          language: lang,
          // `start`/`end` are exact character offsets: several functions can share one line, so lines are not enough.
          meta: (() => {
            const body = Node.isVariableDeclaration(n) ? n.getInitializer() ?? n : n;
            const doc = docOf(n);
            return { exported, method: Node.isMethodDeclaration(n), start: n.getStart(), end: n.getEnd(), complexity: complexity(body), ...(doc ? { doc } : {}) };
          })(),
        });
        return;
      }
      if (!Node.isCallExpression(n)) return;
      const route = expressRoute(n, sf);
      if (!route) return;
      routeCalls.add(n);
      const id = routeId(r, n.getStartLineNumber(), route.method, route.routePath);
      nodes.set(id, {
        id,
        kind: 'route',
        name: `${route.method} ${route.routePath}`,
        loc: loc(sf, n),
        language: lang,
        meta: { method: route.method, path: route.routePath },
      });
      routeSites.push({ call: n, id, sf });
      n.getArguments().slice(1).forEach((arg, i, rest) => {
        const label = i === rest.length - 1 ? 'handler' : 'middleware';
        for (const fn of handlerFunctions(arg)) {
          const fid = functionId(r, `${route.method} ${route.routePath} ${label}`, fn.getStartLineNumber());
          fnIds.set(fn, fid);
          nodes.set(fid, {
            id: fid,
            kind: 'function',
            name: `${route.method} ${route.routePath} ${label}`,
            loc: loc(sf, fn),
            language: lang,
            meta: { exported: false, anonymous: true, method: false, start: fn.getStart(), end: fn.getEnd(), complexity: complexity(fn) },
          });
        }
      });
    });
  }

  const enclosingFunction = (n: Node): string | undefined => {
    for (const a of n.getAncestors()) {
      const id = fnIds.get(a);
      if (id) return id;
    }
    return undefined;
  };

  /** In-project function nodes an expression resolves to (empty for library code or unknowns). */
  const resolveFunctions = (expr: Node): string[] => {
    let sym = expr.getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    return (sym?.getDeclarations() ?? []).map((d) => fnIds.get(d)).filter((id): id is string => Boolean(id));
  };

  const clientCall = (call: CallExpression, sf: SourceFile): { method: string; urlPath: string; host?: string } | undefined => {
    const callee = call.getExpression();
    const args = call.getArguments();
    let method: string | undefined;
    let urlNode: Node | undefined;
    if (Node.isIdentifier(callee) && callee.getText() === 'fetch') {
      method = methodOf(args[1]);
      urlNode = args[0];
    } else if (
      Node.isPropertyAccessExpression(callee) &&
      !usesExpress.get(sf) &&
      ['get', 'post', 'put', 'patch', 'delete'].includes(callee.getName()) &&
      CLIENT_RECEIVER.test(callee.getExpression().getText())
    ) {
      method = callee.getName().toUpperCase();
      urlNode = args[0];
    }
    const urlPath = method && urlText(urlNode) !== undefined ? normalizeUrlPath(urlText(urlNode)!) : undefined;
    const host = absoluteHost(urlNode);
    return method && urlPath ? { method, urlPath, ...(host && !isLocalHost(host) ? { host } : {}) } : undefined;
  };

  // Data access: tables and collections the code reads or writes.
  const detectData = dataDetector(files, declaredDependencies(root, options.files ?? []));
  const addData = (from: string, hit: DataHit, evidence: ReturnType<typeof loc>): void => {
    const id = entityId(hit.store, hit.entity);
    if (!nodes.has(id)) nodes.set(id, { id, kind: 'entity', name: hit.entity, meta: { store: hit.store } });
    addEdge({ from, to: id, kind: 'data', confidence: hit.confidence, evidence, label: hit.op });
  };

  // Pass 2: import, call, route and client-call edges.
  for (const sf of files) {
    const r = rel(sf);
    const fromFile = fileId(r);
    const lang = langOf(sf);

    let usesByName: Map<string, Node[]> | undefined;
    const usesOf = (): Map<string, Node[]> => {
      if (!usesByName) {
        usesByName = new Map();
        for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) usesByName.set(id.getText(), [...(usesByName.get(id.getText()) ?? []), id]);
      }
      return usesByName;
    };
    for (const decl of [...sf.getImportDeclarations(), ...sf.getExportDeclarations()]) {
      const target = decl.getModuleSpecifierSourceFile();
      if (target && inRoot(target)) {
        addEdge({
          from: fromFile,
          to: fileId(rel(target)),
          kind: 'imports',
          confidence: 'exact',
          evidence: loc(sf, decl),
          ...(Node.isImportDeclaration(decl) && importIsDeferred(decl, usesOf()) ? { label: 'deferred' } : {}),
        });
      }
    }

    for (const { node, hits } of taggedSql(sf)) for (const hit of hits) addData(enclosingFunction(node) ?? fromFile, hit, loc(sf, node));

    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (routeCalls.has(call)) continue; // handled below from routeSites
      const callee = call.getExpression();

      // CommonJS require() and dynamic import() are file-level imports.
      if (callee.getText() === 'require' || callee.getKind() === SyntaxKind.ImportKeyword) {
        const arg = call.getArguments()[0];
        if (arg && Node.isStringLiteral(arg)) {
          const decl = arg.getSymbol()?.getDeclarations()[0];
          if (decl && Node.isSourceFile(decl) && inRoot(decl)) {
            // require() inside a function, and every dynamic import(), loads on demand: it cannot
            // form a load-time import cycle.
            const lazy = callee.getKind() === SyntaxKind.ImportKeyword || Boolean(enclosingFunction(call));
            addEdge({
              from: fromFile,
              to: fileId(rel(decl)),
              kind: 'imports',
              confidence: 'exact',
              evidence: loc(sf, call),
              ...(lazy ? { label: 'lazy' } : {}),
            });
          }
        }
        continue;
      }

      const from = enclosingFunction(call) ?? fromFile;
      for (const hit of detectData(call)) addData(from, hit, loc(sf, call));

      const client = clientCall(call, sf);
      if (client) {
        const id = endpointId(r, call.getStartLineNumber(), client.method, client.urlPath);
        nodes.set(id, {
          id,
          kind: 'endpoint',
          name: `${client.method} ${client.urlPath}`,
          loc: loc(sf, call),
          language: lang,
          // `external`: the URL names another host (Google, Stripe ...), so no route of this project can answer it.
          meta: { method: client.method, path: client.urlPath, ...(client.host ? { external: true, host: client.host } : {}) },
        });
        addEdge({ from, to: id, kind: 'http-calls', confidence: 'exact', evidence: loc(sf, call) });
        continue;
      }

      let sym = callee.getSymbol();
      if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
      const decls = sym?.getDeclarations() ?? [];
      const targets = resolveFunctions(callee);

      if (targets.length > 0) {
        for (const to of targets) {
          addEdge({ from, to, kind: 'calls', confidence: 'exact', evidence: loc(sf, call) });
        }
      } else if (
        (!sym && !startsFromExternalPackage(callee)) ||
        decls.some((d) => inRoot(d.getSourceFile()))
      ) {
        // Unresolved, or resolved to in-project code we do not model: keep the gap visible.
        addEdge({
          from,
          to: addUnknown(callee.getText()),
          kind: 'calls',
          confidence: 'heuristic',
          evidence: loc(sf, call),
        });
      }
      // Otherwise it resolved to library/runtime code outside the project: not part of this graph.
    }
  }

  // Routes: `route -> handler/middleware` edges.
  for (const { call, id, sf } of routeSites) {
    const args = call.getArguments().slice(1);
    args.forEach((arg, i) => {
      const label = i === args.length - 1 ? 'handler' : 'middleware';
      const inline = handlerFunctions(arg);
      const targets = inline.length > 0 ? inline.map((fn) => fnIds.get(fn)!) : resolveFunctions(arg);
      for (const to of targets) {
        addEdge({ from: id, to, kind: 'handles', confidence: 'exact', evidence: loc(sf, arg), label });
      }
    });
    // Enclosing code that registers the route (e.g. an `init()` function) keeps its own link.
    const outer = enclosingFunction(call);
    if (outer) addEdge({ from: outer, to: id, kind: 'calls', confidence: 'exact', evidence: loc(sf, call) });
  }

  // Pass 3: references (a function used as a value: callback, export, route handler, `.map(fn)`).
  const simpleName = (n: GraphNode): string => n.name.split('.').pop() ?? n.name;
  const fnNames = new Set([...nodes.values()].filter((n) => n.kind === 'function' && !n.meta?.anonymous).map(simpleName));
  for (const sf of files) {
    const fromFile = fileId(rel(sf));
    sf.forEachDescendant((n) => {
      if (!Node.isIdentifier(n) || !fnNames.has(n.getText())) return;
      const parent = n.getParent();
      if (!parent) return;
      if (
        Node.isImportSpecifier(parent) ||
        Node.isImportClause(parent) ||
        Node.isNamespaceImport(parent) ||
        (Node.isFunctionDeclaration(parent) && parent.getNameNode() === n) ||
        (Node.isVariableDeclaration(parent) && parent.getNameNode() === n) ||
        (Node.isMethodDeclaration(parent) && parent.getNameNode() === n)
      ) {
        return;
      }
      // `f(...)` and `obj.f(...)` are calls and already have call edges.
      if (Node.isCallExpression(parent) && parent.getExpression() === n) return;
      if (
        Node.isPropertyAccessExpression(parent) &&
        parent.getNameNode() === n &&
        Node.isCallExpression(parent.getParent()) &&
        (parent.getParent() as CallExpression).getExpression() === parent
      ) {
        return;
      }
      for (const to of resolveFunctions(n)) {
        const from = enclosingFunction(n) ?? fromFile;
        if (from === to) continue;
        addEdge({ from, to, kind: 'references', confidence: 'exact', evidence: loc(sf, n) });
        const target = nodes.get(to);
        if (from === fromFile && target?.loc?.file === rel(sf) && target.meta) target.meta.exported = true;
      }
    });
  }

  // Pass 4: router mount prefixes. `app.use('/api/users', usersRouter)` makes every route of that router live under /api/users.
  interface Mount { prefix: string; from: string; target: string; router?: string }
  const mounts: Mount[] = [];
  const moduleOf = (expr: Node, here: SourceFile, depth = 0): { file: string; router?: string } | undefined => {
    if (depth > 5) return undefined;
    if (Node.isCallExpression(expr)) {
      const callee = expr.getExpression();
      if (callee.getText() === 'require') {
        const arg = expr.getArguments()[0];
        const decl = arg && Node.isStringLiteral(arg) ? arg.getSymbol()?.getDeclarations()[0] : undefined;
        return decl && Node.isSourceFile(decl) && inRoot(decl) ? { file: rel(decl) } : undefined;
      }
      return moduleOf(callee, here, depth + 1); // a router factory: `makeRouter(ctx)`
    }
    if (Node.isPropertyAccessExpression(expr)) return moduleOf(expr.getExpression(), here, depth + 1);
    if (!Node.isIdentifier(expr)) return undefined;
    let sym = expr.getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    for (const d of sym?.getDeclarations() ?? []) {
      if (Node.isVariableDeclaration(d)) {
        const init = d.getInitializer();
        const viaRequire = init ? moduleOf(init, d.getSourceFile(), depth + 1) : undefined;
        if (viaRequire) return viaRequire;
        if (init && /\bRouter\s*\(/.test(init.getText().slice(0, 80))) return { file: rel(d.getSourceFile()), router: expr.getText() };
        continue;
      }
      const other = d.getSourceFile();
      if (other !== here && inRoot(other)) return { file: rel(other) };
    }
    return undefined;
  };
  for (const sf of files) {
    if (!usesExpress.get(sf)) continue;
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'use') continue;
      const [first, ...rest] = call.getArguments();
      if (!first || !(Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first)) || !first.getLiteralText().startsWith('/')) continue;
      for (const arg of rest) {
        const target = moduleOf(arg, sf);
        if (target) mounts.push({ prefix: first.getLiteralText(), from: rel(sf), target: target.file, router: target.router });
      }
    }
  }
  if (mounts.length > 0) {
    const prefixesOf = (file: string, seen: Set<string>): string[] => {
      const into = mounts.filter((m) => m.target === file && m.from !== file && !seen.has(m.from));
      if (into.length === 0) return [''];
      return into.flatMap((m) => prefixesOf(m.from, new Set([...seen, file])).map((p) => joinPath(p, m.prefix)));
    };
    for (const { call, id, sf } of routeSites) {
      const node = nodes.get(id);
      const callee = call.getExpression();
      if (!node || !Node.isPropertyAccessExpression(callee)) continue;
      const receiver = callee.getExpression().getText();
      const file = rel(sf);
      const local = String(node.meta?.path ?? '');
      const full = new Set<string>();
      for (const m of mounts.filter((x) => x.target === file && (x.router === undefined ? x.from !== file : x.router === receiver))) {
        const parents = m.from === file ? [''] : prefixesOf(m.from, new Set([file]));
        for (const p of parents) full.add(joinPath(joinPath(p, m.prefix), local));
      }
      // Routes registered on the app itself, or on a router nothing mounts, keep their own path.
      if (full.size === 0) continue;
      const paths = [...full].sort();
      node.name = `${node.meta!.method} ${paths[0]}`;
      node.meta = { ...node.meta, path: paths[0], localPath: local, ...(paths.length > 1 ? { paths } : {}) };
    }
  }

  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    version: 1,
    root,
    nodes: [...nodes.values()].sort(byId),
    edges: [...edges.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, e]) => e),
  };
}
