import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, withCookie } from '@/lib/auth/session';
import { pool, query } from '@/lib/db';
import { HttpError } from './errors';
import { notFoundUnless } from './notFound';
import { __bucketCount, __resetRateLimitsForTests, take, TIERS } from './rateLimit';
import { route } from './route';

const ORIGIN = process.env.APP_ORIGIN!;
const req = (method = 'GET', h: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/t`, { method, headers: { 'x-real-ip': '203.0.113.50', ...(method === 'GET' ? {} : { origin: ORIGIN, 'x-pricekin': '1' }), ...h } });

beforeEach(() => __resetRateLimitsForTests());
afterEach(() => vi.useRealTimers());
afterAll(() => pool.end());

describe('rate limits (H2)', () => {
  it.each([
    ['auth', 10, 30],
    ['read', 120, 1],
    ['write', 30, 2],
    ['expensive', 20, 180],
  ] as const)('%s: %i per window, then 429 with Retry-After %is', (tier, cap, retry) => {
    expect(TIERS[tier].cap).toBe(cap);
    for (let i = 0; i < cap; i++) take(tier, 'k');
    const err = (() => {
      try {
        take(tier, 'k');
      } catch (e) {
        return e as HttpError;
      }
    })();
    expect(err).toMatchObject({ code: 'rate_limited', status: 429, headers: { 'Retry-After': String(retry) } });
    take(tier, 'other-key'); // buckets are per key
  });

  it('refills over time (token bucket) and tiers are independent', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    for (let i = 0; i < 10; i++) take('auth', 'u');
    expect(() => take('auth', 'u')).toThrow(HttpError);
    take('write', 'u');
    vi.advanceTimersByTime(30_000);
    take('auth', 'u');
    expect(() => take('auth', 'u')).toThrow(HttpError);
  });

  it('memory is bounded and fails closed: a flood of fresh IP keys never resets live buckets', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const user = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
    for (let i = 0; i < 20; i++) take('expensive', user);
    for (let i = 0; i < 10; i++) take('auth', '203.0.113.7/32');
    const v6 = (i: number) => `2001:db8:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}::/64`;
    let refused = 0;
    for (let i = 0; i < 100_050; i++) {
      try {
        take('auth', v6(i));
      } catch {
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(0); // store full of live buckets → new IP keys get 429
    expect(__bucketCount()).toBeLessThanOrEqual(100_001);
    expect(() => take('expensive', user)).toThrow(HttpError); // user bucket untouched by IP pressure
    expect(() => take('auth', '203.0.113.7/32')).toThrow(HttpError); // exhausted IP bucket not reset
    // Once flood buckets refill they are swept and new keys are accepted again.
    vi.advanceTimersByTime(5 * 60_000);
    expect(() => take('auth', '192.0.2.250/32')).not.toThrow();
  });

  it('route() returns 429 + Retry-After per tier, keyed by user when signed in', async () => {
    const r = route({ auth: 'none', rate: 'auth' }, async () => ({ ok: true }));
    for (let i = 0; i < 10; i++) expect((await r(req('POST'))).status).toBe(200);
    const res = await r(req('POST'));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(await res.json()).toEqual({ error: { code: 'rate_limited', message: 'too many requests, slow down' } });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    // Another IP prefix has its own bucket.
    expect((await r(req('POST', { 'x-real-ip': '203.0.113.51' }))).status).toBe(200);

    const [u] = await query<{ id: string }>(
      "insert into users (email, display_name, password_hash, status) values ('rl' || gen_random_uuid() || '@t.test', 'R', 'x', 'active') returning id",
    );
    const { token } = await createSession(u!.id);
    const w = route({ auth: 'user', rate: 'write' }, async () => ({ ok: true }));
    const cookie = { cookie: `__Host-pk_session=${token}` };
    for (let i = 0; i < 30; i++) expect((await w(req('POST', { ...cookie, 'x-real-ip': `198.51.100.${i}` }))).status).toBe(200);
    expect((await w(req('POST', { ...cookie, 'x-real-ip': '198.51.100.99' }))).status).toBe(429);
  });

  it('the ip pre-bucket runs before the session lookup', async () => {
    const r = route({ auth: 'user', rate: 'read' }, async () => ({}));
    for (let i = 0; i < 600; i++) take('ip', '203.0.113.60/32');
    const res = await r(req('GET', { 'x-real-ip': '203.0.113.60' }));
    expect(res.status).toBe(429);
  });
});

describe('route() envelope (H1/H5/H8/H9)', () => {
  it('CSRF: Origin must equal APP_ORIGIN (not the Host) and x-pricekin: 1, on every non-safe method', async () => {
    const r = route({ auth: 'none', rate: 'write' }, async () => ({ ok: true }));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await r(req(method))).status).toBe(200);
      const noOrigin = new Request(`${ORIGIN}/api/t`, { method, headers: { 'x-pricekin': '1', host: 'pricekin.test' } });
      expect(await (await r(noOrigin)).json()).toMatchObject({ error: { code: 'csrf' } });
      expect((await r(req(method, { origin: 'https://evil.test' }))).status).toBe(403);
      expect((await r(req(method, { 'x-pricekin': '0' }))).status).toBe(403);
      expect((await r(req(method, { origin: 'null' }))).status).toBe(403);
    }
    expect((await r(req('GET'))).status).toBe(200); // safe methods skip CSRF
  });

  it('notFoundUnless throws 404 not_found for falsy values only', async () => {
    const r = route({ auth: 'none', rate: 'read' }, async (_q, ctx) => {
      notFoundUnless(ctx.params.id === 'mine');
      return { ok: true };
    });
    const mine = await r(req(), { params: Promise.resolve({ id: 'mine' }) });
    expect(mine.status).toBe(200);
    const other = await r(req(), { params: Promise.resolve({ id: 'theirs' }) });
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: { code: 'not_found', message: 'not_found' } });
    for (const v of [0, '', null, undefined]) expect(() => notFoundUnless(v)).toThrow(HttpError);
  });

  it('Set-Cookie from a handler survives; no-store and no validators on every response', async () => {
    const r = route({ auth: 'none', rate: 'write' }, async () => {
      const res = withCookie({ ok: true }, '__Host-pk_session=abc; HttpOnly; Secure; SameSite=Lax; Path=/');
      res.headers.set('ETag', '"x"');
      res.headers.set('Last-Modified', 'Wed, 21 Oct 2015 07:28:00 GMT');
      return res;
    });
    const res = await r(req('POST'));
    expect(res.headers.getSetCookie()).toEqual(['__Host-pk_session=abc; HttpOnly; Secure; SameSite=Lax; Path=/']);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('last-modified')).toBeNull();
    expect(await res.json()).toEqual({ ok: true });
    const empty = await route({ auth: 'none', rate: 'write' }, async () => undefined)(req('POST'));
    expect(empty.status).toBe(204);
  });

  it('unexpected errors are logged and answered as generic internal', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = route({ auth: 'none', rate: 'read' }, async () => {
      throw new Error('db password=hunter2 leaked?');
    });
    const res = await r(req());
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(JSON.stringify({ error: { code: 'internal', message: 'internal' } }));
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('stepUp routes need step_up_at within 5 minutes', async () => {
    const [u] = await query<{ id: string }>(
      "insert into users (email, display_name, password_hash, status) values ('su' || gen_random_uuid() || '@t.test', 'S', 'x', 'active') returning id",
    );
    const s = await createSession(u!.id);
    const r = route({ auth: 'user', rate: 'write', stepUp: true }, async () => ({ ok: true }));
    const call = () => r(req('POST', { cookie: `__Host-pk_session=${s.token}` }));
    expect(await (await call()).json()).toMatchObject({ error: { code: 'step_up_required' } });
    await query("update sessions set step_up_at = now() - interval '4 minutes' where token_hash = $1", [s.tokenHash]);
    expect((await call()).status).toBe(200);
    await query("update sessions set step_up_at = now() - interval '6 minutes' where token_hash = $1", [s.tokenHash]);
    expect((await call()).status).toBe(403);
  });
});
