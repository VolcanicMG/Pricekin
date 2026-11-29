import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import { login } from './login';
import * as pw from './password';

// Count real scrypt verifies behind the login route (P8-1 attack test).
vi.mock('./password', async (orig) => {
  const m = await orig<typeof import('./password')>();
  return { ...m, verifyPassword: vi.fn(m.verifyPassword) };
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
