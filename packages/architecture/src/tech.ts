import type { ExternalKind } from './model';

interface Tech {
  name: string;
  kind: ExternalKind;
  npm: string[];
  py: string[];
}

/** Datastores and message brokers recognised from a project's declared dependencies. Only declared packages count as evidence. */
export const TECH: Tech[] = [
  { name: 'PostgreSQL', kind: 'datastore', npm: ['pg', 'postgres', 'pg-promise', '@neondatabase/serverless'], py: ['psycopg2', 'psycopg2-binary', 'psycopg', 'asyncpg'] },
  { name: 'MySQL', kind: 'datastore', npm: ['mysql', 'mysql2'], py: ['pymysql', 'mysqlclient', 'mysql-connector-python'] },
  { name: 'MongoDB', kind: 'datastore', npm: ['mongodb', 'mongoose'], py: ['pymongo', 'motor', 'mongoengine'] },
  { name: 'SQLite', kind: 'datastore', npm: ['better-sqlite3', 'sqlite3'], py: ['aiosqlite'] },
  { name: 'Redis', kind: 'datastore', npm: ['redis', 'ioredis'], py: ['redis'] },
  { name: 'Elasticsearch', kind: 'datastore', npm: ['@elastic/elasticsearch'], py: ['elasticsearch'] },
  { name: 'Kafka', kind: 'broker', npm: ['kafkajs'], py: ['kafka-python', 'confluent-kafka', 'aiokafka'] },
  { name: 'RabbitMQ', kind: 'broker', npm: ['amqplib'], py: ['pika', 'aio-pika'] },
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Packages named in a package.json `dependencies` or `optionalDependencies` (dev dependencies are tooling, not architecture). */
export function npmDependencies(packageJson: string): Set<string> {
  try {
    const parsed = JSON.parse(packageJson) as { dependencies?: object; optionalDependencies?: object };
    return new Set([...Object.keys(parsed.dependencies ?? {}), ...Object.keys(parsed.optionalDependencies ?? {})]);
  } catch {
    return new Set();
  }
}

/** True when a Python requirements or pyproject text names the package as a whole word. */
export function mentionsPythonPackage(text: string, pkg: string): boolean {
  return new RegExp(`(^|[\\s"'\\[,])${escapeRe(pkg)}($|[\\s=<>~!;\\[\\]"',])`, 'im').test(text);
}
