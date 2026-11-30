import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession } from '@/lib/auth/session';
import { route } from '@/lib/http/route';
import { int, obj, str } from '@/lib/http/validate';
import { ipPrefix } from '@/lib/http/clientIp';
import { HttpError } from '@/lib/http/errors';
import { safeHref } from '@/lib/http/safeHref';

afterAll(() => pool.end());

const ORIGIN = process.env.APP_ORIGIN!;
const mutate = (cookie?: string) =>
  new Request('http://x/api/t', { method: 'POST', headers: { origin: ORIGIN, 'x-pricekin': '1', ...(cookie ? { cookie } : {}) } });
const ok = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => ({ userId: ctx.session.userId }));
const adminOnly = route({ auth: 'admin', rate: 'write' }, async () => ({ ok: true }));

let n = 0;
/** Inserts an active user and returns a session cookie for it. */
async function signedIn(role: 'admin' | 'member' = 'member', totpEnabled = false): Promise<{ id: string; cookie: string }> {
  const [u] = await query<{ id: string }>(
    `insert into users (email, display_name, password_hash, status, role, totp_enabled)
     values ($1, 'T', 'x', 'active', $2, $3) returning id`,
    [`u${++n}@test`, role, totpEnabled],
  );
  const { token } = await createSession(u!.id);
  return { id: u!.id, cookie: `__Host-pk_session=${token}` };
}

describe('day-0 scaffold', () => {
  it('applies migrations as pricekin_migrate with checksums', async () => {
    const c = new pg.Client({ connectionString: process.env.TEST_MIGRATE_URL });
    await c.connect();
    try {
      const { rows } = await c.query<{ name: string; sha256: Buffer; owner: string }>(
        `select name, sha256, (select tableowner from pg_tables where tablename = 'schema_migrations') as owner
           from schema_migrations`,
      );
      expect(rows.map((r) => r.name)).toContain('001_init.sql');
      expect(rows[0]?.sha256).toHaveLength(32);
      expect(rows[0]?.owner).toBe('pricekin_migrate');
    } finally {
      await c.end();
    }
    const [t] = await query<{ relpersistence: string }>("select relpersistence from pg_class where relname = 'login_throttle'");
    expect(t?.relpersistence).toBe('u');
  });

  it('app role cannot update audit_log or run DDL', async () => {
    await query("insert into audit_log (action) values ('test.insert')");
    await expect(query("update audit_log set action = 'x'")).rejects.toThrow(/permission denied/);
    await expect(query('delete from audit_log')).rejects.toThrow(/permission denied/);
    await expect(query('create table evil (x int)')).rejects.toThrow(/permission denied/);
    await expect(query('select * from schema_migrations')).rejects.toThrow(/permission denied/);
  });

  it('DB enforces one grab per solo item', async () => {
    const owner = await signedIn();
    const a = await signedIn();
    const b = await signedIn();
    const [item] = await query<{ id: string }>(
      "insert into items (owner_id, title) values ($1, 'gift') returning id",
      [owner.id],
    );
    await query("insert into gift_claims (item_id, mode) values ($1, 'solo')", [item!.id]);
    await query("insert into grabs (item_id, mode, user_id) values ($1, 'solo', $2)", [item!.id, a.id]);
    await expect(query("insert into grabs (item_id, mode, user_id) values ($1, 'solo', $2)", [item!.id, b.id])).rejects.toThrow(
      /grabs_solo_one/,
    );
    // mode must match the givers' claim (v0.12)
    await expect(query("insert into grabs (item_id, mode, user_id) values ($1, 'group', $2)", [item!.id, b.id])).rejects.toThrow(
      /foreign key/,
    );
  });

  it('products.search matches full-text and trigram queries (v0.4)', async () => {
    await query("insert into products (title, brand, category) values ('Sony WH-1000XM5 Headphones', 'Sony', 'audio')");
    const fts = await query<{ title: string }>("select title from products where search @@ websearch_to_tsquery('english', 'sony headphone')");
    expect(fts).toHaveLength(1);
    const trgm = await query<{ title: string }>("select title from products where similarity(title, 'sonny headphnes') > 0.2");
    expect(trgm).toHaveLength(1);
  });

  it('route() rejects a missing session with 401 unauthenticated', async () => {
    const res = await ok(mutate());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'unauthenticated', message: 'unauthenticated' } });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('route() accepts a valid session', async () => {
    const u = await signedIn();
    const res = await ok(mutate(u.cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: u.id });
  });

  it('admin routes: 404 for members; TOTP optional by default (v0.13), enrollment-only under the admins policy', async () => {
    expect((await adminOnly(mutate((await signedIn('member')).cookie))).status).toBe(404);
    const bare = (await signedIn('admin', false)).cookie;
    expect((await adminOnly(mutate(bare))).status).toBe(200);
    await query("insert into app_settings (key, value) values ('totp_policy', '\"admins\"') on conflict (key) do update set value = excluded.value");
    try {
      const noTotp = await adminOnly(mutate(bare));
      expect(noTotp.status).toBe(403);
      expect((await noTotp.json()).error.code).toBe('totp_enroll_required');
      expect((await adminOnly(mutate((await signedIn('admin', true)).cookie))).status).toBe(200);
    } finally {
      await query("update app_settings set value = '\"off\"' where key = 'totp_policy'");
    }
  });

  it('CSRF rejects a bad Origin and a missing x-pricekin header', async () => {
    const bad = await ok(new Request('http://x/api/t', { method: 'POST', headers: { origin: 'https://evil.test', 'x-pricekin': '1' } }));
    expect(bad.status).toBe(403);
    expect((await bad.json()).error.code).toBe('csrf');
    const noHeader = await ok(new Request('http://x/api/t', { method: 'DELETE', headers: { origin: ORIGIN } }));
    expect((await noHeader.json()).error.code).toBe('csrf');
  });

  it('route() passes through an immutable Response (redirect) and still sets no-store', async () => {
    const r = route({ auth: 'none', rate: 'read' }, async () => Response.redirect('https://pricekin.test/x', 303));
    const res = await r(new Request('http://x/api/r'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://pricekin.test/x');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('validate.obj strict rejects unknown fields; str strips bidi', () => {
    const v = obj({ name: str({ max: 10 }), n: int({ min: 0, max: 5 }) }, { strict: true });
    expect(v({ name: 'ok', n: 1 })).toEqual({ name: 'ok', n: 1 });
    expect(() => v({ name: 'ok', n: 1, admin: true })).toThrow(HttpError);
    expect(() => v({ name: 'x'.repeat(11), n: 1 })).toThrow(/length/);
    expect(str({ max: 10 })('a‮b‏c؜')).toBe('abc');
  });

  it('safeHref allows only credential-free http(s)', () => {
    expect(safeHref('https://shop.example/p')).toBe('https://shop.example/p');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('https://user:pw@shop.example/')).toBeNull();
  });

  it('ipPrefix keys v4 on /32 and v6 on /64', () => {
    expect(ipPrefix('203.0.113.7')).toBe('203.0.113.7/32');
    expect(ipPrefix('2001:db8:0:1:2:3:4:5')).toBe('2001:db8:0:1::/64');
    expect(ipPrefix('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipPrefix('::ffff:198.51.100.2')).toBe('198.51.100.2/32');
  });
});
