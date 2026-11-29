import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { accountDelayMs, clearFailures, reserveAttempt, throttleSubject, unlockUser } from './lockout';

afterAll(() => pool.end());
vi.spyOn(console, 'log').mockImplementation(() => {});

const IP = '203.0.113.9/32';
const lockedForMin = async (key: string) => {
  const [r] = await query<{ m: number }>('select round(extract(epoch from locked_until - now()) / 60)::int as m from login_throttle where key = $1', [key]);
  return r?.m ?? null;
};
const reserve = (s: string, ip = IP) => reserveAttempt(s, ip, { userId: null }).then(() => 'ok', (e: HttpError) => e.code);
// Lets the next account-wide attempt through without waiting (moves the last attempt into the past).
const ageAccount = (s: string) => query("update login_throttle set updated_at = now() - interval '1 minute' where key = $1", [`a:${s}`]);

describe('lockout (H3b, P8-1)', () => {
  it('the 5th reservation per (account, IP prefix) locks for 15 min; then 423 with Retry-After; audited', async () => {
    const id = randomUUID();
    for (let i = 0; i < 5; i++) expect(await reserve(id)).toBe('ok');
    expect(await lockedForMin(`ai:${id}|${IP}`)).toBe(15);
    await ageAccount(id);
    const err = await reserveAttempt(id, IP, { userId: null }).catch((e: HttpError) => e);
    expect(err).toMatchObject({ code: 'locked', status: 423 });
    expect(Number((err as HttpError).headers['Retry-After'])).toBeGreaterThan(890);
    const [a] = await query<{ ip_prefix: string; meta: { fails: number } }>(
      "select ip_prefix, meta from audit_log where action = 'auth.lockout' order by id desc limit 1",
    );
    expect(a).toMatchObject({ ip_prefix: IP, meta: { fails: 5 } });
  });

  it('a rejected attempt counts nothing', async () => {
    const id = randomUUID();
    for (let i = 0; i < 5; i++) await reserve(id);
    await ageAccount(id);
    for (let i = 0; i < 3; i++) expect(await reserve(id)).toBe('locked');
    const rows = await query<{ key: string; fails: number }>('select key, fails from login_throttle where key like $1 order by key', [`%${id}%`]);
    expect(rows.map((r) => r.fails)).toEqual([5, 5]);
  });

  it('doubles after each expired lock and caps at 24 h', async () => {
    const id = randomUUID();
    const key = `ai:${id}|${IP}`;
    const expire = () => query("update login_throttle set locked_until = now() - interval '1 second' where key = $1", [key]);
    for (let i = 0; i < 5; i++) await reserve(id);
    await expire();
    await ageAccount(id);
    await reserve(id);
    expect(await lockedForMin(key)).toBe(30);
    await expire();
    await ageAccount(id);
    await reserve(id);
    expect(await lockedForMin(key)).toBe(60);
    await query('update login_throttle set fails = 40, locked_until = null where key = $1', [key]);
    await ageAccount(id);
    await reserve(id);
    expect(await lockedForMin(key)).toBe(24 * 60);
  });

  it('account-wide: never a hard lock on another prefix, an early 429 inside the delay window instead', async () => {
    const id = randomUUID();
    for (let i = 0; i < 5; i++) expect(await reserve(id, `198.51.100.${i}/32`)).toBe('ok');
    const err = await reserveAttempt(id, '192.0.2.1/32', { userId: null }).catch((e: HttpError) => e);
    expect(err).toMatchObject({ code: 'rate_limited', status: 429, headers: { 'Retry-After': '1' } });
    const [a] = await query<{ fails: number; locked_until: Date | null }>('select fails, locked_until from login_throttle where key = $1', [`a:${id}`]);
    expect(a).toEqual({ fails: 5, locked_until: null });
    expect(await query('select 1 from login_throttle where key = $1', [`ai:${id}|192.0.2.1/32`])).toHaveLength(0);
    await ageAccount(id);
    expect(await reserve(id, '192.0.2.1/32')).toBe('ok');
    expect([4, 5, 6, 7, 10, 50].map(accountDelayMs)).toEqual([0, 1000, 2000, 4000, 30000, 30000]);
  });

  it('attack: after 5 account failures, 20 parallel attempts from 20 /64s are rejected at once, not slept', async () => {
    const id = randomUUID();
    for (let i = 0; i < 5; i++) await reserve(id, `2001:db8:${i}:1::/64`);
    const t0 = Date.now();
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(id, `2001:db8:a${i}:1::/64`)));
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r.filter((x) => x === 'rate_limited').length).toBeGreaterThanOrEqual(19);
  });

  it('attack: 20 parallel attempts from one prefix reserve at most 5', async () => {
    const id = randomUUID();
    const r = await Promise.all(Array.from({ length: 20 }, () => reserve(id)));
    expect(r.filter((x) => x === 'ok').length).toBeLessThanOrEqual(5);
    expect(r.filter((x) => x === 'ok').length + r.filter((x) => x === 'locked').length).toBe(20);
  });

  it('unknown emails lock the same way (stand-in subject), so lockout reveals nothing', async () => {
    const s = throttleSubject(null, 'Nobody@Example.test');
    expect(s).toBe(throttleSubject(null, 'nobody@example.test '));
    for (let i = 0; i < 5; i++) await reserve(s);
    await ageAccount(s);
    expect(await reserve(s)).toBe('locked');
  });

  it('success clears; unlockUser clears every lock and delay', async () => {
    const id = randomUUID();
    for (let i = 0; i < 4; i++) await reserve(id);
    await clearFailures(id, IP);
    expect(await query('select 1 from login_throttle where key like $1', [`%${id}%`])).toHaveLength(0);
    for (let i = 0; i < 5; i++) await reserve(id);
    expect(await unlockUser(id)).toBe(2);
    expect(await reserve(id)).toBe('ok');
  });
});
