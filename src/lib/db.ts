import 'server-only';
import pg from 'pg';

const g = globalThis as typeof globalThis & { __pricekinPool?: pg.Pool };

/** Shared pool as `pricekin_app`; cached on globalThis so dev HMR doesn't leak pools. */
export const pool: pg.Pool = (g.__pricekinPool ??= new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
}));

/** A pool or a checked-out client: anything `query`/`tx` callers can run SQL on. */
export type Db = pg.Pool | pg.PoolClient;

/**
 * Runs one parameterized statement (S3: never interpolate values into `sql`).
 * @param sql SQL text with `$1..$n` placeholders.
 * @param params Placeholder values.
 * @param db Client to run on, e.g. the one `tx` hands you; defaults to the pool.
 * @returns The result rows.
 */
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  db: Db = pool,
): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/**
 * Runs `fn` inside BEGIN/COMMIT on one client; rolls back and rethrows on any error.
 * @param fn Work to do; must use the given client for every statement.
 * @returns Whatever `fn` returns.
 */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
