import fs from 'node:fs';
import path from 'node:path';
import { Node, SyntaxKind, type CallExpression, type SourceFile } from 'ts-morph';
import { sqlTables, type Confidence, type DataOp } from '@codeatlas/core';

export interface DataHit {
  store: string;
  entity: string;
  op: DataOp;
  confidence: Confidence;
}

const READ = new Set(['find', 'findOne', 'findMany', 'findFirst', 'findUnique', 'findById', 'findByPk', 'findAll', 'findBy', 'findOneBy', 'findAndCount', 'findFirstOrThrow', 'findUniqueOrThrow', 'findOneOrFail', 'count', 'countDocuments', 'estimatedDocumentCount', 'aggregate', 'groupBy', 'exists', 'distinct', 'findAndCountAll', 'getMany', 'getOne']);
const WRITE = new Set(['create', 'createMany', 'insert', 'insertMany', 'insertOne', 'update', 'updateMany', 'updateOne', 'upsert', 'save', 'bulkCreate', 'findOneAndUpdate', 'findByIdAndUpdate', 'replaceOne', 'increment', 'decrement', 'merge']);
const DELETE = new Set(['delete', 'deleteMany', 'deleteOne', 'destroy', 'remove', 'findOneAndDelete', 'findByIdAndDelete', 'findOneAndRemove', 'softDelete']);
const opOf = (method: string): DataOp | undefined => (READ.has(method) ? 'read' : WRITE.has(method) ? 'write' : DELETE.has(method) ? 'delete' : undefined);

const SQL_CALLS = /^(query|execute|exec|raw|run|all|get|prepare|unsafe|queryRaw|executeRaw|\$queryRaw|\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe|many|one|oneOrNone|none|any|manyOrNone)$/;

/** Declared dependencies of every package.json in the scan: ORM patterns count only when the ORM is really used. */
export function declaredDependencies(root: string, files: string[]): Set<string> {
  const out = new Set<string>();
  for (const pj of files.filter((f) => f === 'package.json' || f.endsWith('/package.json'))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, pj), 'utf8')) as Record<string, Record<string, string> | undefined>;
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) for (const d of Object.keys(pkg[k] ?? {})) out.add(d);
    } catch {
      /* not JSON */
    }
  }
  return out;
}

/** The text of a string or template literal, with `${…}` kept so dynamic table names stay visible. */
function literalText(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return n.getLiteralText();
  if (Node.isTemplateExpression(n)) return n.getText().slice(1, -1);
  return undefined;
}

export function sqlHits(text: string | undefined): DataHit[] {
  if (!text) return [];
  return sqlTables(text).map((t) => ({ store: 'sql', entity: t.table, op: t.op, confidence: t.dynamic ? 'heuristic' : 'exact' }));
}

/**
 * Recognises data access in one project: model definitions are collected first (mongoose.model('User', …),
 * sequelize.define('users', …), `class X extends Model`), then each call is checked against the ORM patterns and for SQL.
 */
export function dataDetector(files: SourceFile[], deps: Set<string>) {
  // Declarations that stand for a model, by the declaration node itself, so imports and re-exports resolve to them.
  const models = new Map<Node, { store: string; entity: string }>();
  const has = (...names: string[]) => names.some((n) => deps.has(n));
  for (const sf of files) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression().getText();
      const first = literalText(call.getArguments()[0]);
      if (!first) continue;
      const store = /(^|\.)model$/.test(callee) && has('mongoose') ? 'mongoose' : /(^|\.)define$/.test(callee) && has('sequelize', 'sequelize-typescript') ? 'sequelize' : undefined;
      if (!store) continue;
      const target = call.getFirstAncestor((a) => Node.isVariableDeclaration(a) || Node.isExportAssignment(a) || Node.isFunctionLikeDeclaration(a));
      if (target && (Node.isVariableDeclaration(target) || Node.isExportAssignment(target))) models.set(target, { store, entity: first });
    }
    if (has('sequelize', 'sequelize-typescript')) {
      for (const cls of sf.getClasses()) {
        if (/\bModel\b/.test(cls.getExtends()?.getText() ?? '') && cls.getName()) models.set(cls, { store: 'sequelize', entity: cls.getName()! });
      }
    }
  }

  // The same models by the name they are declared under: CommonJS `const { Order } = require('./models')` does not
  // resolve to the declaration, so a known model name is the fallback (and is marked as inferred, not exact).
  const byName = new Map<string, { store: string; entity: string }>();
  for (const [decl, m] of models) {
    const name = Node.isVariableDeclaration(decl) || Node.isClassDeclaration(decl) ? decl.getName() : undefined;
    if (name && !byName.has(name)) byName.set(name, m);
  }

  const modelOf = (receiver: Node): { store: string; entity: string; exact: boolean } | undefined => {
    let sym = receiver.getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    for (const d of sym?.getDeclarations() ?? []) {
      const m = models.get(d) ?? (Node.isSourceFile(d) ? undefined : models.get(d.getParent() ?? d));
      if (m) return { ...m, exact: true };
    }
    const named = Node.isIdentifier(receiver) ? byName.get(receiver.getText()) : undefined;
    return named ? { ...named, exact: false } : undefined;
  };

  return function detect(call: CallExpression): DataHit[] {
    const callee = call.getExpression();
    const hits: DataHit[] = [];

    // Raw SQL: db.query('SELECT …'), pool.execute(`…`), knex.raw(…), prisma.$queryRawUnsafe(…).
    const method = Node.isPropertyAccessExpression(callee) ? callee.getName() : Node.isIdentifier(callee) ? callee.getText() : '';
    if (SQL_CALLS.test(method)) hits.push(...sqlHits(literalText(call.getArguments()[0])));

    if (Node.isPropertyAccessExpression(callee)) {
      const op = opOf(callee.getName());
      const receiver = callee.getExpression();
      if (op) {
        // Prisma: prisma.user.findMany() (receiver is `<client>.<model>`).
        if (has('@prisma/client', 'prisma') && Node.isPropertyAccessExpression(receiver) && /^[a-z]/.test(receiver.getName())) {
          hits.push({ store: 'prisma', entity: receiver.getName(), op, confidence: 'inferred' });
        } else {
          // Mongoose and Sequelize models traced to their definition.
          const m = modelOf(Node.isPropertyAccessExpression(receiver) ? receiver.getNameNode() : receiver);
          if (m) hits.push({ store: m.store, entity: m.entity, op, confidence: m.exact ? 'exact' : 'inferred' });
          // TypeORM: a Repository<Entity> or getRepository(Entity).
          else if (has('typeorm')) {
            const typeText = receiver.getType().getText(receiver);
            const repo = /Repository<(?:typeof )?(?:import\([^)]*\)\.)?(\w+)>/.exec(typeText)?.[1];
            const viaCall = Node.isCallExpression(receiver) && /getRepository$/.test(receiver.getExpression().getText()) ? receiver.getArguments()[0]?.getText() : undefined;
            const entity = repo ?? viaCall;
            if (entity) hits.push({ store: 'typeorm', entity, op, confidence: repo ? 'exact' : 'inferred' });
          }
        }
      }
    }

    // Knex: knex('users').where(…).update(…): the table is the call's argument, the operation the method chained after it.
    if (has('knex') && Node.isIdentifier(callee) && /^(knex|db|trx|k)$/.test(callee.getText())) {
      const table = literalText(call.getArguments()[0]);
      if (table) {
        let op: DataOp = 'read';
        for (let up: Node | undefined = call.getParent(); up && (Node.isPropertyAccessExpression(up) || Node.isCallExpression(up)); up = up.getParent()) {
          if (Node.isPropertyAccessExpression(up)) {
            const name = up.getName();
            if (name === 'insert' || name === 'update' || name === 'upsert' || name === 'increment' || name === 'decrement') op = 'write';
            else if (name === 'del' || name === 'delete' || name === 'truncate') op = 'delete';
          }
        }
        hits.push({ store: 'sql', entity: table.toLowerCase(), op, confidence: 'exact' });
      }
    }
    return hits;
  };
}

/** SQL in tagged templates: sql`SELECT …`, Prisma.sql`…`. */
export function taggedSql(sf: SourceFile): Array<{ node: Node; hits: DataHit[] }> {
  return sf.getDescendantsOfKind(SyntaxKind.TaggedTemplateExpression)
    .filter((t) => /(^|\.)(sql|SQL|raw)$/.test(t.getTag().getText()))
    .map((t) => ({ node: t, hits: sqlHits(t.getTemplate().getText().slice(1, -1)) }))
    .filter((x) => x.hits.length > 0);
}
