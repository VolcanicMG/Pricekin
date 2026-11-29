import pg from 'pg';
import { migrate } from '../scripts/migrate';

const DB_NAME = 'pricekin_test';

/** Builds a fresh `pricekin_test` database on TEST_DATABASE_URL's server and migrates it. */
export default async function setup(): Promise<() => Promise<void>> {
  const admin = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';
  const exec = async (sql: string) => {
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  await exec(`drop database if exists ${DB_NAME} with (force)`);
  await exec(`create database ${DB_NAME}`);

  const url = new URL(admin);
  url.pathname = `/${DB_NAME}`;
  await migrate(url.href);
  // Workers inherit env; src/lib/db.ts reads DATABASE_URL.
  process.env.DATABASE_URL = url.href;
  process.env.APP_ORIGIN ??= 'https://pricekin.test';

  return async () => {
    await exec(`drop database if exists ${DB_NAME} with (force)`);
  };
}
