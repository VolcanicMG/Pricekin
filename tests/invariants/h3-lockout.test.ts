// H3/H3b: hard lockout is keyed per (account, IP prefix); account-wide failures only add delay.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { ROOT, api, missing, user } from '../helpers/api';

afterAll(() => pool.end());

const PW = 'correct horse battery staple 42';
// platform: hashPassword + __setScryptCostForTests (confirmed by lead).
const PW_MODULE = join(ROOT, 'src/lib/auth/password.ts');
const canHash = existsSync(PW_MODULE);

async function loginUser() {
  const u = await user();
  if (canHash) {
    const pw = (await import(PW_MODULE)) as { hashPassword: (pw: string) => Promise<string>; __setScryptCostForTests: (log2N?: number) => void };
    // Cheap fixture hash; the versioned hash string carries its own cost, so login verifies it as stored.
    pw.__setScryptCostForTests(10);
    try {
      await query('update users set password_hash = $2, password_changed_at = now() - interval \'1 minute\' where id = $1', [u.id, await pw.hashPassword(PW)]);
    } finally {
      pw.__setScryptCostForTests();
    }
  }
  return u;
}
const login = (email: string, password: string, ip: string) => api('POST', '/api/auth/login', { body: { email, password }, ip });

describe.skipIf(missing('POST /api/auth/login'))('H3 login lockout', () => {
  it('5 fails from one IP hard-lock that (account, IP) only', { timeout: 120_000 }, async () => {
    const u = await loginUser();
    for (let i = 0; i < 5; i++) expect((await login(u.email, 'wrong password here', '192.0.2.10')).status).toBe(401);
    const locked = await login(u.email, PW, '192.0.2.10');
    expect(locked.status).toBe(423);
    expect(locked.json.error.code).toBe('locked');

    const elsewhere = await login(u.email, canHash ? PW : 'wrong password here', '192.0.2.11');
    expect(elsewhere.status).not.toBe(423);
    if (canHash) expect(elsewhere.status).toBe(200);

    const rows = await query<{ key: string }>('select key from login_throttle where key like $1', [`%${u.id}%`]);
    expect(rows.map((r) => r.key).sort()).toEqual(expect.arrayContaining([`a:${u.id}`, `ai:${u.id}|192.0.2.10/32`]));
  });

  it('the lock covers the whole IPv6 /64', { timeout: 120_000 }, async () => {
    const u = await loginUser();
    for (let i = 0; i < 5; i++) await login(u.email, 'wrong password here', `2001:db8:7:7::${i + 1}`);
    expect((await login(u.email, PW, '2001:db8:7:7::ffff')).status).toBe(423);
    expect((await login(u.email, 'wrong password here', '2001:db8:7:8::1')).status).not.toBe(423);
  });

  it('account-wide failures from many IPs never hard-lock, and delay stays ≤ 30 s', { timeout: 180_000 }, async () => {
    const u = await loginUser();
    for (let i = 0; i < 8; i++) await login(u.email, 'wrong password here', `198.18.0.${i + 1}`);
    const t0 = performance.now();
    const r = await login(u.email, canHash ? PW : 'wrong password here', '198.18.1.1');
    expect(performance.now() - t0).toBeLessThan(31_000);
    expect(r.status).not.toBe(423);
    if (canHash) expect(r.status).toBe(200);
  });

  it('unknown and wrong-password logins are indistinguishable', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    const wrong = await login(u.email, 'wrong password here', '192.0.2.50');
    const unknown = await login(`nobody-${Date.now()}@test.invalid`, 'wrong password here', '192.0.2.51');
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.text).toBe(wrong.text);
  });

  it('lockouts are audited with the IP prefix', { timeout: 120_000 }, async () => {
    const u = await loginUser();
    for (let i = 0; i < 6; i++) await login(u.email, 'wrong password here', '192.0.2.77');
    const rows = await query<{ ip_prefix: string }>(
      `select ip_prefix from audit_log where action like 'auth.%lock%' and (target = $1 or actor_id = $1)`,
      [u.id],
    );
    expect(rows.map((r) => r.ip_prefix)).toContain('192.0.2.77/32');
  });

  it.skipIf(!canHash)('a successful login sets a __Host- HttpOnly Secure SameSite=Lax cookie (H4)', async () => {
    const u = await loginUser();
    const r = await login(u.email, PW, '192.0.2.90');
    expect(r.status).toBe(200);
    const c = r.headers.get('set-cookie') ?? '';
    expect(c).toMatch(/^__Host-pk_session=/);
    for (const attr of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\//i]) expect(c).toMatch(attr);
    expect(c).not.toMatch(/Domain=/i);
  });
});
