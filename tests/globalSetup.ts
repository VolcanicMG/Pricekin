import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { migrate } from '../scripts/migrate';

const DB_NAME = 'pricekin_test';
// Test-cluster-only role passwords (db-test is tmpfs, bound to 127.0.0.1).
const PW = { pricekin_migrate: 'test-migrate', pricekin_app: 'test-app' } as const;

/**
 * Builds a fresh `pricekin_test` database the way production does: db/bootstrap.sql as the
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
  await exec(urlFor(), await readFile(new URL('../db/bootstrap.sql', import.meta.url), 'utf8'));
  for (const [role, pw] of Object.entries(PW)) await exec(superUrl, `alter role ${role} password '${pw}'`);
  await migrate(urlFor('pricekin_migrate'));

  // Workers inherit env; src/lib/db.ts reads DATABASE_URL.
  process.env.DATABASE_URL = urlFor('pricekin_app');
  process.env.TEST_MIGRATE_URL = urlFor('pricekin_migrate');
  process.env.APP_ORIGIN ??= 'https://pricekin.test';

  return async () => {
    await exec(superUrl, `drop database if exists ${DB_NAME} with (force)`);
  };
}
