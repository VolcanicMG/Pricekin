import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { migrate } from '../scripts/migrate';

// Per-run DB: every role's worktree shares the one db-test container.
const DB_NAME = process.env.TEST_DB_NAME ?? `pricekin_test_${process.pid}`;
// Test-cluster-only role passwords (db-test is tmpfs, bound to 127.0.0.1).
const PW = { pricekin_migrate: 'test-migrate', pricekin_app: 'test-app' } as const;

/**
 * Builds a fresh per-run `pricekin_test_<pid>` database the way production does: db/bootstrap.sql as the
 * superuser, then migrations as `pricekin_migrate`. Tests' app pool connects as `pricekin_app`.
 * Exposes DATABASE_URL (app) and TEST_MIGRATE_URL (migrate) to test workers.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const superUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';
  const exec = async (url: string, sql: string) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const urlFor = (user?: keyof typeof PW) => {
    const u = new URL(superUrl);
    u.pathname = `/${DB_NAME}`;
    if (user) {
      u.username = user;
      u.password = PW[user];
    }
    return u.href;
  };

  await exec(superUrl, `drop database if exists ${DB_NAME} with (force)`);
  await exec(superUrl, `create database ${DB_NAME}`);
  const bootstrap = await readFile(new URL('../db/bootstrap.sql', import.meta.url), 'utf8');
  // Roles are cluster-wide: concurrent runs race on create/alter role (23505, 42710, XX000 "tuple concurrently
  // updated"), so serialize the role-touching steps with a session advisory lock.
  const lock = new pg.Client({ connectionString: superUrl });
  await lock.connect();
  try {
    await lock.query('select pg_advisory_lock(727401)');
    await exec(urlFor(), bootstrap);
    for (const [role, pw] of Object.entries(PW)) await exec(superUrl, `alter role ${role} password '${pw}'`);
  } finally {
    await lock.end();
  }
  await migrate(urlFor('pricekin_migrate'));

  // Workers inherit env; src/lib/db.ts reads DATABASE_URL.
  process.env.DATABASE_URL = urlFor('pricekin_app');
  process.env.TEST_MIGRATE_URL = urlFor('pricekin_migrate');
  process.env.APP_KEY ??= randomBytes(32).toString('base64');
  process.env.APP_ORIGIN ??= 'https://pricekin.test';

  return async () => {
    await exec(superUrl, `drop database if exists ${DB_NAME} with (force)`);
  };
}
