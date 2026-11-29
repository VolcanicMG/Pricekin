import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession } from '@/lib/auth/session';
import { route } from '@/lib/http/route';
import { int, obj, str } from '@/lib/http/validate';
import { ipPrefix } from '@/lib/http/clientIp';
import { HttpError } from '@/lib/http/errors';

afterAll(() => pool.end());

const ORIGIN = process.env.APP_ORIGIN!;
const ok = route({ auth: 'user', rate: 'write', csrf: true }, async (_req, ctx) => ({ userId: ctx.session.userId }));

describe('day-0 scaffold', () => {
  it('applies migrations', async () => {
    const applied = await query<{ name: string }>('select name from schema_migrations');
    expect(applied.map((r) => r.name)).toContain('001_init.sql');
    const [t] = await query<{ relpersistence: string }>("select relpersistence from pg_class where relname = 'login_throttle'");
    expect(t?.relpersistence).toBe('u');
  });

  it('route() rejects a missing session with 401 unauthenticated', async () => {
    const res = await ok(new Request('http://x/api/t', { method: 'POST', headers: { origin: ORIGIN, 'x-pricekin': '1' } }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'unauthenticated', message: 'unauthenticated' } });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('route() accepts a valid session', async () => {
    const [u] = await query<{ id: string }>(
      "insert into users (email, display_name, password_hash, status) values ('a@test', 'A', 'x', 'active') returning id",
    );
    const { token } = await createSession(u!.id);
    const res = await ok(
      new Request('http://x/api/t', { method: 'POST', headers: { origin: ORIGIN, 'x-pricekin': '1', cookie: `__Host-pk_session=${token}` } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: u!.id });
  });

  it('CSRF rejects a bad Origin and a missing x-pricekin header', async () => {
    const bad = await ok(new Request('http://x/api/t', { method: 'POST', headers: { origin: 'https://evil.test', 'x-pricekin': '1' } }));
    expect(bad.status).toBe(403);
    expect((await bad.json()).error.code).toBe('csrf');
    const noHeader = await ok(new Request('http://x/api/t', { method: 'POST', headers: { origin: ORIGIN } }));
    expect((await noHeader.json()).error.code).toBe('csrf');
  });

  it('validate.obj strict rejects unknown fields', () => {
    const v = obj({ name: str({ max: 10 }), n: int({ min: 0, max: 5 }) }, { strict: true });
    expect(v({ name: 'ok', n: 1 })).toEqual({ name: 'ok', n: 1 });
    expect(() => v({ name: 'ok', n: 1, admin: true })).toThrow(HttpError);
    expect(() => v({ name: 'x'.repeat(11), n: 1 })).toThrow(/length/);
  });

  it('ipPrefix keys v4 on /32 and v6 on /64', () => {
    expect(ipPrefix('203.0.113.7')).toBe('203.0.113.7/32');
    expect(ipPrefix('2001:db8:0:1:2:3:4:5')).toBe('2001:db8:0:1::/64');
    expect(ipPrefix('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipPrefix('::ffff:198.51.100.2')).toBe('198.51.100.2/32');
  });
});
