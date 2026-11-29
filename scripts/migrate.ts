import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../db/migrations');

/**
 * Applies every pending `db/migrations/NNN_name.sql` in filename order, each in its own
 * transaction, recording name + sha256 in `schema_migrations`. Fails on a badly named file or
 * an applied migration whose content changed. A session advisory lock serialises concurrent runs.
 * Expects db/bootstrap.sql to have run once as a superuser.
 * @param connectionString Postgres URL connecting as `pricekin_migrate`.
 * @returns Names of the migrations applied by this run.
 */
export async function migrate(connectionString: string): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("select pg_advisory_lock(hashtext('pricekin:migrate'))");
    // Normally created by db/bootstrap.sql; kept so a bare database still works.
    await client.query(`create table if not exists schema_migrations (
      name text primary key, sha256 bytea not null, applied_at timestamptz not null default now())`);
    const done = new Map(
      (await client.query<{ name: string; sha256: Buffer }>('select name, sha256 from schema_migrations')).rows.map((r) => [r.name, r.sha256]),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    const badName = files.find((f) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(f));
    if (badName) throw new Error(`bad migration filename: ${badName} (want NNN_lower_snake.sql)`);
    for (const file of files) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      const sum = createHash('sha256').update(sql).digest();
      const prev = done.get(file);
      if (prev) {
        if (!prev.equals(sum)) throw new Error(`migration ${file} changed after it was applied`);
        continue;
      }
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name, sha256) values ($1, $2)', [file, sum]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw new Error(`migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(file);
    }
  } finally {
    await client.end();
  }
  return applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL_MIGRATE;
  if (!url) {
    console.error('DATABASE_URL_MIGRATE (connecting as pricekin_migrate) is required');
    process.exit(1);
  }
  migrate(url).then(
    (applied) => console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date'),
    (err: unknown) => {
      console.error((err as Error).message);
      process.exit(1);
    },
  );
}
