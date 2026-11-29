import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as signupPOST } from '@/app/api/auth/signup/route';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { emailFingerprint } from './signup';
import { login } from './login';
import * as pw from './password';

// Count real scrypt verifies behind the login route (P8-1 attack test).
vi.mock('./password', async (orig) => {
  const m = await orig<typeof import('./password')>();
  return { ...m, verifyPassword: vi.fn(m.verifyPassword), hashPassword: vi.fn(m.hashPassword) };
});

const ORIGIN = process.env.APP_ORIGIN!;
beforeAll(() => pw.__setScryptCostForTests(10));
afterAll(async () => {
  pw.__setScryptCostForTests();
  await pool.end();
});
vi.spyOn(console, 'log').mockImplementation(() => {});

describe('login under attack (P8-1)', () => {
  it('20 concurrent wrong-password logins from one /64: at most 5 reach verifyPassword, the rest get 423', async () => {
    const email = `attack.${Date.now()}@example.test`;
    await query("insert into users (email, display_name, password_hash, status) values ($1, 'V', $2, 'active')", [
      email,
      await pw.hashPassword('violet-tram-41-orbit'),
    ]);
    vi.mocked(pw.verifyPassword).mockClear();
    // login() directly: the route's auth bucket (10/5 min per /64) would otherwise answer first.
    const statuses = await Promise.all(
      Array.from({ length: 20 }, () =>
        login(new Request(`${ORIGIN}/api/auth/login`), { email, password: 'wrong-password-123' }, { ipPrefix: '2001:db8:77:1::/64' }).then(
          () => 200,
          (e: { status: number }) => e.status,
        ),
      ),
    );
    expect(vi.mocked(pw.verifyPassword).mock.calls.length).toBeLessThanOrEqual(5);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(5);
    expect(statuses.filter((s) => s === 423).length).toBeGreaterThanOrEqual(15);
  });
});

describe('signup timing (P11-2)', () => {
  it('free, taken and deleted emails each cost exactly one hash in approval mode', async () => {
    await query("update app_settings set value = '\"approval\"' where key = 'registration_mode'");
    await query("delete from users where status = 'pending'");
    const taken = `taken.${Date.now()}@example.test`;
    await query("insert into users (email, display_name, password_hash, status) values ($1, 'T', 'x', 'active')", [taken]);
    const gone = `gone.${Date.now()}@example.test`;
    await query("insert into audit_log (action, meta) values ('user.delete', $1)", [{ emailFp: emailFingerprint(gone)[0] }]);
    const bodies = new Set<string>();
    for (const email of [`free.${Date.now()}@example.test`, taken, gone]) {
      __resetRateLimitsForTests();
      vi.mocked(pw.hashPassword).mockClear();
      const res = await signupPOST(
        new Request(`${ORIGIN}/api/auth/signup`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'x-pricekin': '1', 'x-real-ip': '198.51.100.77' },
          body: JSON.stringify({ email, displayName: 'N', password: 'violet-tram-41-orbit' }),
        }),
      );
      bodies.add(`${res.status} ${await res.text()}`);
      expect(vi.mocked(pw.hashPassword)).toHaveBeenCalledTimes(1);
    }
    expect([...bodies]).toEqual(['200 {"status":"pending"}']);
    await query("update app_settings set value = '\"invite_only\"' where key = 'registration_mode'");
  });
});
