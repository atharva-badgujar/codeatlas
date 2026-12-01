import { describe, expect, it } from 'vitest';
import { fileId, memorySource, routeId, type Graph, type GraphNode } from '@codeatlas/core';
import { detectAuthIssues } from '../src/index';

// Login checks run on a hand-built graph plus an in-memory Source, like the other detectors.
const fileNode = (name: string): GraphNode => ({ id: fileId(name), kind: 'file', name, language: name.endsWith('.py') ? 'py' : 'js' });
const check = (files: Record<string, string>, extra: Partial<Graph> = {}) =>
  detectAuthIssues({ version: 1, root: '/virtual', nodes: [...Object.keys(files).map(fileNode), ...(extra.nodes ?? [])], edges: extra.edges ?? [] }, memorySource(files));
const rules = (files: Record<string, string>) => check(files).map((f) => `${f.rule}:${f.certainty}`).sort();

describe('login checks on single files', () => {
  it('flags a password check that is not awaited, in every shape that always passes', () => {
    expect(rules({ 'a.js': 'if (!bcrypt.compare(pw, hash)) fail();' })).toEqual(['unawaited-check:certain']);
    expect(rules({ 'a.js': 'const ok = ok2 && bcrypt.compare(pw, hash);' })).toEqual(['unawaited-check:certain']);
  });

  it('leaves alone a password check that is awaited, chained or given a callback', () => {
    expect(rules({ 'a.js': 'if (await bcrypt.compare(pw, hash)) ok();' })).toEqual([]);
    expect(rules({ 'a.js': 'return bcrypt.compare(pw, hash);' })).toEqual([]);
    expect(rules({ 'a.js': 'bcrypt.compare(pw, hash).then((ok) => done(ok));' })).toEqual([]);
    expect(rules({ 'a.js': 'if (bcrypt.compare(pw, hash, (err, ok) => cb(ok))) {}' })).toEqual([]);
  });

  it('reports a plain password comparison, but less firmly next to a hash, and not for confirmation fields', () => {
    expect(rules({ 'a.js': 'if (user.password === password) ok();' })).toEqual(['plain-password-compare:likely']);
    expect(rules({ 'a.py': 'if user.password == password:\n    ok()\n' })).toEqual(['plain-password-compare:likely']);
    expect(rules({ 'a.js': 'const h = sha256(password);\nif (user.password === h && password === user.passwordHash) ok();' })).toEqual([]);
    expect(rules({ 'a.js': 'const hash = sha(x);\nif (stored.password === other.password) ok();' })).toEqual(['plain-password-compare:possible']);
    expect(rules({ 'a.js': 'if (password !== confirmPassword) bad();' })).toEqual([]);
    expect(rules({ 'a.js': "if (field === 'password') bad();" })).toEqual([]);
  });

  it('ignores problems that only appear in comments or docstrings', () => {
    expect(rules({ 'a.js': '// if (!bcrypt.compare(pw, hash)) fail();\n/* user.password === password */' })).toEqual([]);
    expect(rules({ 'a.py': '"""\nif user.password == password: md5\n"""\n# hashlib.md5(password)\n' })).toEqual([]);
  });

  it('flags MD5 and SHA-1 only when a password is nearby', () => {
    expect(rules({ 'a.py': 'digest = hashlib.sha1(password.encode()).hexdigest()' })).toEqual(['weak-password-hash:likely']);
    expect(rules({ 'a.js': "const etag = crypto.createHash('md5').update(body).digest('hex');" })).toEqual([]);
  });

  it('flags a logged password but not a message that mentions the word, or a length', () => {
    expect(rules({ 'a.js': 'console.log("user", req.body.password);' })).toEqual(['password-logged:likely']);
    expect(rules({ 'a.js': 'console.log(`login ${password}`);' })).toEqual(['password-logged:likely']);
    expect(rules({ 'a.py': 'print(f"trying {password}")' })).toEqual(['password-logged:likely']);
    expect(rules({ 'a.js': "console.log('Invalid password');" })).toEqual([]);
    expect(rules({ 'a.js': 'console.log(password.length, passwordError);' })).toEqual([]);
  });

  it('checks token handling: unverified, no algorithm, no expiry, and a secret in the code', () => {
    expect(rules({ 'a.js': 'const c = jwt.decode(token);' })).toEqual(['jwt-unverified:likely']);
    expect(rules({ 'a.js': 'const c = jwt.decode(token); jwt.verify(token, key);' })).toEqual([]);
    expect(rules({ 'a.py': 'jwt.decode(t, key, options={"verify_signature": False})' })).toEqual(['jwt-unverified:certain']);
    expect(rules({ 'a.py': 'jwt.decode(t, key, algorithms=["HS256"])' })).toEqual([]);
    expect(rules({ 'a.js': "jwt.verify(t, key, { algorithms: ['none'] });" })).toEqual(['jwt-alg-none:certain']);
    expect(rules({ 'a.js': 'jwt.verify(t, key, { ignoreExpiration: true });' })).toEqual(['jwt-ignores-expiry:likely']);
    expect(rules({ 'a.js': 'jwt.sign(payload, key);' })).toEqual(['jwt-no-expiry:possible']);
    expect(rules({ 'a.js': "jwt.sign(payload, key, { expiresIn: '1h' });" })).toEqual([]);
    expect(rules({ 'a.js': "jwt.sign(payload, 'hunter2', { expiresIn: '1h' });" })).toEqual(['hardcoded-secret:certain']);
    expect(rules({ 'a.js': "const secret = process.env.JWT_SECRET || 'dev-secret';" })).toEqual(['hardcoded-secret:likely']);
    expect(rules({ 'a.py': 'SECRET_KEY = os.environ.get("SECRET_KEY", "changeme")' })).toEqual(['hardcoded-secret:likely']);
    expect(rules({ 'a.js': "const secret = process.env.JWT_SECRET; const secretName = 'x-secret';" })).toEqual([]);
  });

  it('does not mistake messages, labels and field assignments for secrets, and finds the Flask config form', () => {
    expect(rules({ 'a.js': 'errors.clientSecret = "Enter the client secret.";' })).toEqual([]);
    expect(rules({ 'a.js': 'const fields = { oauthClientSecret: "auth", jwtSecret: "x" };' })).toEqual([]);
    expect(rules({ 'a.js': 'if (!ok) e.oauthClientSecret = "required-value";' })).toEqual([]);
    expect(rules({ 'a.py': 'app.config["SECRET_KEY"] = "dev-key-123"' })).toEqual(['hardcoded-secret:likely']);
  });

  it('is less firm when a decode has an explanation nearby', () => {
    expect(rules({ 'a.js': 'const t = jwt.sign(p, k, o);\nconst { exp } = jwt.decode(t);' })).toEqual(['jwt-no-expiry:possible', 'jwt-unverified:possible'].sort());
    const py = 'def peek(t):\n    return jwt.decode(t, options={"verify_signature": False})\ndef check(t, key):\n    return jwt.decode(t, key, algorithms=["RS256"])\n';
    expect(rules({ 'a.py': py })).toEqual(['jwt-unverified:possible']);
  });

  it('is less firm about a password a setup script prints once', () => {
    expect(rules({ 'scripts/seed.js': 'console.log(`Generated password: ${password}`);' })).toEqual(['password-logged:possible']);
  });

  it('names the function a problem is in, and keeps one finding per function and check', () => {
    const src = 'function login(a, b) {\n  console.log(a.password);\n  console.log(b.password);\n}\n';
    const fn: GraphNode = { id: 'fn:a.js#login@1', kind: 'function', name: 'login', loc: { file: 'a.js', startLine: 1, endLine: 4 }, language: 'js' };
    const found = check({ 'a.js': src }, { nodes: [fn] });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: 'password-logged', nodeIds: [fn.id], title: 'Password written to a log: login' });
    expect(found[0].evidence.map((l) => l.startLine)).toEqual([2, 3]);
  });

  it('flags a login that answers differently for an unknown user and a wrong password', () => {
    const src = "function login(req) {\n  if (!user) return fail('User not found');\n  if (!ok) return fail('Wrong password');\n}\nfunction other() {\n  return fail('User not found');\n}\n";
    const nodes: GraphNode[] = [
      { id: 'fn:a.js#login@1', kind: 'function', name: 'login', loc: { file: 'a.js', startLine: 1, endLine: 4 }, language: 'js' },
      { id: 'fn:a.js#other@5', kind: 'function', name: 'other', loc: { file: 'a.js', startLine: 5, endLine: 7 }, language: 'js' },
    ];
    const found = check({ 'a.js': src }, { nodes });
    expect(found.map((f) => `${f.rule}:${f.nodeIds[0]}`)).toEqual(['user-enumeration:fn:a.js#login@1']);
  });

  it('skips test files', () => {
    expect(rules({ 'a.test.js': 'jwt.sign(p, "secret-value");' })).toEqual([]);
  });
});

describe('routes with no login check', () => {
  const route = (line: number, method: string, path: string, file = 'app.js'): GraphNode => ({
    id: routeId(file, line, method, path),
    kind: 'route',
    name: `${method} ${path}`,
    loc: { file, startLine: line, endLine: line },
    language: 'js',
    meta: { method, path },
  });
  const routes = [route(1, 'POST', '/items'), route(2, 'DELETE', '/items/:id'), route(3, 'POST', '/login')];
  const flagged = (code: string) => check({ 'app.js': code }, { nodes: routes }).filter((f) => f.rule === 'unprotected-route').map((f) => f.title);

  it('flags the route that skips the check the others use, never a public one', () => {
    expect(flagged("app.post('/items', requireAuth, add);\napp.delete('/items/:id', remove);\napp.post('/login', login);\n")).toEqual([
      'Route with no login check: DELETE /items/:id',
    ]);
  });

  it('leaves alone a route that reads a one-time token from a link, and public flows like accepting an invite', () => {
    const approve = route(4, 'POST', '/approve');
    const handler: GraphNode = { id: 'fn:app.js#POST /approve handler@4', kind: 'function', name: 'POST /approve handler', loc: { file: 'app.js', startLine: 4, endLine: 4 }, language: 'js' };
    const edges: Graph['edges'] = [{ from: approve.id, to: handler.id, kind: 'handles', confidence: 'exact', label: 'handler' }];
    const nodes = [...routes, approve, handler, route(5, 'POST', '/accept-invite')];
    const code = "app.post('/items', requireAuth, add);\napp.delete('/items/:id', remove);\napp.post('/login', login);\napp.post('/approve', (req, res) => { use(req.query.token); });\napp.post('/accept-invite', accept);\n";
    expect(check({ 'app.js': code }, { nodes, edges }).filter((f) => f.rule === 'unprotected-route').map((f) => f.title)).toEqual([
      'Route with no login check: DELETE /items/:id',
    ]);
  });

  it('says nothing when no route checks anything (there is no convention to compare with)', () => {
    expect(flagged("app.post('/items', add);\napp.delete('/items/:id', remove);\napp.post('/login', login);\n")).toEqual([]);
  });

  it('says nothing when the check is applied to the whole app in one place', () => {
    expect(flagged("app.post('/items', requireAuth, add);\napp.delete('/items/:id', remove);\napp.use(requireAuth);\n")).toEqual([]);
  });

  it('applies a check on one router only to that router file', () => {
    const files = {
      'routes.js': "router.use(requireAuth);\nrouter.post('/a', add);\nrouter.delete('/b', rm);\n",
      'other.js': "app.post('/x', requireAuth, add);\napp.delete('/y', rm);\n",
    };
    const nodes = [route(2, 'POST', '/a', 'routes.js'), route(3, 'DELETE', '/b', 'routes.js'), route(1, 'POST', '/x', 'other.js'), route(2, 'DELETE', '/y', 'other.js')];
    expect(check(files, { nodes }).map((f) => f.title)).toEqual(['Route with no login check: DELETE /y']);
  });

  it('treats a router mounted behind a check as protected, even though its paths are relative to the mount', () => {
    const files = {
      'app.js': "const users = require('./users');\napp.use('/users', requireAuth, users);\napp.post('/z', requireAuth, z);\napp.delete('/w', w);\n",
      'users.js': "router.post('/', add);\nrouter.delete('/:id', rm);\n",
    };
    const nodes = [route(3, 'POST', '/z'), route(4, 'DELETE', '/w'), route(1, 'POST', '/', 'users.js'), route(2, 'DELETE', '/:id', 'users.js')];
    expect(check(files, { nodes }).map((f) => f.title)).toEqual(['Route with no login check: DELETE /w']);
  });

  it('does not count session or cookie middleware as a login check for the whole app', () => {
    expect(flagged("app.post('/items', requireAuth, add);\napp.delete('/items/:id', remove);\napp.use(session({}));\n")).toEqual([
      'Route with no login check: DELETE /items/:id',
    ]);
  });
});
