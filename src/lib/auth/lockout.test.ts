import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import { accountDelayMs, enforceThrottle, recordFailure, throttleSubject, unlockUser } from './lockout';

afterAll(() => pool.end());
vi.spyOn(console, 'log').mockImplementation(() => {});

const IP = '203.0.113.9/32';
const lockedForMin = async (key: string) => {
  const [r] = await query<{ m: number }>('select round(extract(epoch from locked_until - now()) / 60)::int as m from login_throttle where key = $1', [key]);
  return r?.m ?? null;
};

describe('lockout (H3b)', () => {
  it('5 fails per (account, IP prefix) → 15 min hard lock with Retry-After; audited with the prefix', async () => {
    const id = randomUUID();
    for (let i = 0; i < 4; i++) await recordFailure(id, IP, { userId: null });
    await expect(enforceThrottle(id, IP)).resolves.toBeUndefined();
    await recordFailure(id, IP, { userId: null });
    expect(await lockedForMin(`ai:${id}|${IP}`)).toBe(15);
    const err = await enforceThrottle(id, IP).catch((e) => e);
    expect(err).toMatchObject({ code: 'locked', status: 423 });
    expect(Number(err.headers['Retry-After'])).toBeGreaterThan(890);
    const [a] = await query<{ ip_prefix: string; meta: { fails: number } }>(
      "select ip_prefix, meta from audit_log where action = 'auth.lockout' order by id desc limit 1",
    );
    expect(a).toMatchObject({ ip_prefix: IP, meta: { fails: 5 } });
  });

  it('doubles after each expired lock and caps at 24 h', async () => {
    const id = randomUUID();
    const key = `ai:${id}|${IP}`;
    for (let i = 0; i < 5; i++) await recordFailure(id, IP, { userId: null });
    await query("update login_throttle set locked_until = now() - interval '1 second' where key = $1", [key]);
    await recordFailure(id, IP, { userId: null });
    expect(await lockedForMin(key)).toBe(30);
    await recordFailure(id, IP, { userId: null });
    expect(await lockedForMin(key)).toBe(60);
    await query('update login_throttle set fails = 40 where key = $1', [key]);
    await recordFailure(id, IP, { userId: null });
    expect(await lockedForMin(key)).toBe(24 * 60);
  });

  it('account-wide failures never hard-lock another IP prefix, only delay (cap 30 s)', async () => {
    const id = randomUUID();
    for (let i = 0; i < 6; i++) await recordFailure(id, `198.51.100.${i}/32`, { userId: null });
    const [a] = await query<{ fails: number; locked_until: Date | null }>('select fails, locked_until from login_throttle where key = $1', [`a:${id}`]);
    expect(a).toEqual({ fails: 6, locked_until: null });
    const t0 = Date.now();
    await expect(enforceThrottle(id, '192.0.2.1/32')).resolves.toBeUndefined();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900); // 6 fails → 2 s
    expect([4, 5, 6, 7, 10, 50].map(accountDelayMs)).toEqual([0, 1000, 2000, 4000, 30000, 30000]);
  });

  it('unknown emails lock the same way (stand-in subject), so lockout reveals nothing', async () => {
    const s = throttleSubject(null, 'Nobody@Example.test');
    expect(s).toBe(throttleSubject(null, 'nobody@example.test '));
    for (let i = 0; i < 5; i++) await recordFailure(s, IP, { userId: null });
    await expect(enforceThrottle(s, IP)).rejects.toMatchObject({ code: 'locked' });
  });

  it('unlockUser clears every lock and delay for the account', async () => {
    const id = randomUUID();
    for (let i = 0; i < 5; i++) await recordFailure(id, IP, { userId: null });
    expect(await unlockUser(id)).toBe(2);
    await expect(enforceThrottle(id, IP)).resolves.toBeUndefined();
  });
});
