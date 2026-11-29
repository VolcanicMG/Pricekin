// v0.12 migration 008: existing items' owner-chosen mode/target move to giver-side gift_claims.
// Runs 001-007 on a scratch database, seeds pre-008 rows, then applies 008 and checks the result.
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SUPER = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';
const NAME = `pricekin_mig008_${process.pid}`;
const DIR = new URL('../db/migrations/', import.meta.url);

/** Runs `fn` on a fresh client and closes it. */
async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const urlFor = (user?: string, pw?: string) => {
  const u = new URL(SUPER);
  u.pathname = `/${NAME}`;
  if (user) [u.username, u.password] = [user, pw!];
  return u.href;
};

let db: pg.Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  await withClient(SUPER, (c) => c.query(`drop database if exists ${NAME} with (force)`).then(() => c.query(`create database ${NAME}`)));
  const bootstrap = await readFile(new URL('../db/bootstrap.sql', import.meta.url), 'utf8');
  // Same cluster-wide role lock as globalSetup.
  await withClient(SUPER, async (lock) => {
    await lock.query('select pg_advisory_lock(727401)');
    await withClient(urlFor(), (c) => c.query(bootstrap));
  });
  db = new pg.Client({ connectionString: urlFor('pricekin_migrate', 'test-migrate') });
  await db.connect();
  for (const f of (await readdir(DIR)).filter((f) => f.endsWith('.sql') && f < '008').sort()) await db.query(await readFile(new URL(f, DIR), 'utf8'));

  const one = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
  const userId = (n: string) => one(`insert into users (email, display_name, password_hash, status) values ($1, $2, 'x', 'active') returning id`, [`${n}@m.test`, n]);
  const [owner, a, b] = [await userId('owner'), await userId('a'), await userId('b')];
  const itemId = (title: string, mode: string, target: number | null) =>
    one('insert into items (owner_id, title, mode, target_cents) values ($1, $2, $3, $4) returning id', [owner, title, mode, target]);
  const grab = (item: string, mode: string, user: string, cents: number | null) =>
    db.query('insert into grabs (item_id, mode, user_id, amount_cents, note) values ($1, $2, $3, $4, $5)', [item, mode, user, cents, `n-${user}`]);

  ids.groupFunded = await itemId('group with contributions', 'group', 5000);
  await grab(ids.groupFunded, 'group', a, 2000);
  await grab(ids.groupFunded, 'group', b, 1000);
  ids.groupNoTarget = await itemId('group, no goal, one contributor', 'group', null);
  await grab(ids.groupNoTarget, 'group', a, null);
  ids.groupEmpty = await itemId('group nobody joined', 'group', 3000);
  ids.soloGrabbed = await itemId('solo reserved', 'solo', null);
  await grab(ids.soloGrabbed, 'solo', b, null);
  ids.soloFree = await itemId('solo free', 'solo', null);

  await db.query(await readFile(new URL('008_giver_gift_mode.sql', DIR), 'utf8'));
});

afterAll(async () => {
  await db?.end();
  await withClient(SUPER, (c) => c.query(`drop database if exists ${NAME} with (force)`));
});

describe('migration 008 (v0.12 giver-side gift type)', () => {
  it('grabbed group items become open group gifts with their target; empty ones become plain items; solo grabs stay solo', async () => {
    const claims = (await db.query<{ item_id: string; mode: string; target_cents: number | null }>('select item_id, mode, target_cents from gift_claims')).rows;
    const byId = Object.fromEntries(claims.map((c) => [c.item_id, { mode: c.mode, target: c.target_cents }]));
    expect(byId).toEqual({
      [ids.groupFunded!]: { mode: 'group', target: 5000 },
      [ids.groupNoTarget!]: { mode: 'group', target: null },
      [ids.soloGrabbed!]: { mode: 'solo', target: null },
    });
    const grabs = (await db.query<{ item_id: string; mode: string; amount_cents: number | null; note: string }>('select item_id, mode, amount_cents, note from grabs order by amount_cents')).rows;
    expect(grabs).toHaveLength(4);
    for (const g of grabs) expect(g.mode).toBe(byId[g.item_id]!.mode);
    expect(grabs.map((g) => g.amount_cents)).toEqual([1000, 2000, null, null]);
  });

  it('drops the owner-side columns and the immutability trigger', async () => {
    const cols = (await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'items'`)).rows.map((r) => r.column_name);
    expect(cols).not.toContain('mode');
    expect(cols).not.toContain('target_cents');
    expect((await db.query(`select 1 from pg_trigger where tgname = 'items_mode_immutable'`)).rows).toEqual([]);
  });

  it('a migrated solo claim converts with its grab (FK cascade) and the app role can use the table', async () => {
    await db.query(`update gift_claims set mode = 'group', target_cents = 100 where item_id = $1`, [ids.soloGrabbed]);
    expect((await db.query('select mode from grabs where item_id = $1', [ids.soloGrabbed])).rows).toEqual([{ mode: 'group' }]);
    const privs = (await db.query<{ p: string }>(`select privilege_type as p from information_schema.role_table_grants where grantee = 'pricekin_app' and table_name = 'gift_claims' order by 1`)).rows;
    expect(privs.map((r) => r.p)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
  });
});
