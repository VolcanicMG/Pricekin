// H3/H3b as built (P8-1, P11-1): the hard lock is keyed (account, IP prefix) → 423. Account-wide
// failures never lock: inside the window logins get an early 429 + Retry-After ≤ 30 s with no hash.
// Prefixes the account logged in from in the last 90 d (known_prefixes) skip that window.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { ROOT, absent, api, missing, user } from '../helpers/api';

afterAll(() => pool.end());

const PW = 'correct horse battery staple 42';
const WRONG = 'wrong password here';
// platform: hashPassword + __setScryptCostForTests.
const PW_MODULE = join(ROOT, 'src/lib/auth/password.ts');
const canHash = existsSync(PW_MODULE);

async function loginUser() {
  const u = await user();
  if (canHash) {
    const pw = (await import(PW_MODULE)) as { hashPassword: (pw: string) => Promise<string>; __setScryptCostForTests: (log2N?: number) => void };
    // Cheap fixture hash; the versioned hash string carries its own cost, so login verifies it as stored.
    pw.__setScryptCostForTests(10);
    try {
      await query("update users set password_hash = $2, password_changed_at = now() - interval '1 minute' where id = $1", [u.id, await pw.hashPassword(PW)]);
    } finally {
      pw.__setScryptCostForTests();
    }
  }
  return u;
}
const login = (email: string, password: string, ip: string) => api('POST', '/api/auth/login', { body: { email, password }, ip });

/** Five wrong passwords from one IP: hard-locks (account, that prefix) and opens the account-wide window. */
async function burn(email: string, ip: string) {
  for (let i = 0; i < 5; i++) expect((await login(email, WRONG, ip)).status).toBe(401);
}

/** An early account-wide refusal: 429 rate_limited, Retry-After 1..30 s. */
function expectWindow(r: Awaited<ReturnType<typeof login>>) {
  expect(r.status).toBe(429);
  expect(r.json.error.code).toBe('rate_limited');
  const after = Number(r.headers.get('retry-after'));
  expect(after).toBeGreaterThanOrEqual(1);
  expect(after).toBeLessThanOrEqual(30);
}

describe.skipIf(missing('POST /api/auth/login'))('H3 login lockout', () => {
  it('5 fails from one IP hard-lock that (account, IP) with 423, even for the right password', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    await burn(u.email, '192.0.2.10');
    const locked = await login(u.email, PW, '192.0.2.10');
    expect(locked.status).toBe(423);
    expect(locked.json.error.code).toBe('locked');
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);

    const rows = await query<{ key: string }>('select key from login_throttle where key like $1', [`%${u.id}%`]);
    expect(rows.map((r) => r.key)).toEqual(expect.arrayContaining([`a:${u.id}`, `ai:${u.id}|192.0.2.10/32`]));
  });

  it('another unknown prefix gets the early 429 window, never 423', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    await burn(u.email, '192.0.2.20');
    const r = await login(u.email, canHash ? PW : WRONG, '192.0.2.21');
    expectWindow(r);
  });

  it.skipIf(absent(!canHash))('a prefix the owner logged in from (known_prefixes) still gets in during an attack', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    expect((await login(u.email, PW, '192.0.2.30')).status).toBe(200); // records the known prefix
    await burn(u.email, '192.0.2.31'); // attacker elsewhere
    expectWindow(await login(u.email, PW, '192.0.2.32')); // a stranger is throttled
    expect((await login(u.email, PW, '192.0.2.30')).status).toBe(200); // the owner is not
  });

  it('the hard lock covers the whole IPv6 /64; another /64 is only throttled', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    for (let i = 0; i < 5; i++) await login(u.email, WRONG, `2001:db8:7:7::${i + 1}`);
    expect((await login(u.email, PW, '2001:db8:7:7::ffff')).status).toBe(423);
    expect((await login(u.email, WRONG, '2001:db8:7:8::1')).status).not.toBe(423);
  });

  it('account-wide failures from many IPs never hard-lock; window refusals are fast (no hash)', { timeout: 120_000 }, async () => {
    const u = await loginUser();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await login(u.email, WRONG, `198.18.0.${i + 1}`);
      statuses.push(r.status);
      if (r.status === 429) {
        expectWindow(r);
        expect(r.ms).toBeLessThan(250); // no scrypt
      }
    }
    expect(statuses).not.toContain(423);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5)).toContain(429);
  });

  it('unknown and wrong-password logins are indistinguishable', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    const wrong = await login(u.email, WRONG, '192.0.2.50');
    const unknown = await login(`nobody-${Date.now()}@test.invalid`, WRONG, '192.0.2.51');
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.text).toBe(wrong.text);
  });

  it('lockouts are audited with the IP prefix', { timeout: 60_000 }, async () => {
    const u = await loginUser();
    await burn(u.email, '192.0.2.77');
    const rows = await query<{ ip_prefix: string }>(
      `select ip_prefix from audit_log where action like 'auth.%lock%' and (target = $1 or actor_id = $2::uuid)`,
      [u.id, u.id],
    );
    expect(rows.map((r) => r.ip_prefix)).toContain('192.0.2.77/32');
  });

  it.skipIf(absent(!canHash))('a successful login sets a __Host- HttpOnly Secure SameSite=Lax cookie (H4)', async () => {
    const u = await loginUser();
    const r = await login(u.email, PW, '192.0.2.90');
    expect(r.status).toBe(200);
    const c = r.headers.get('set-cookie') ?? '';
    expect(c).toMatch(/^__Host-pk_session=/);
    for (const attr of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\//i]) expect(c).toMatch(attr);
    expect(c).not.toMatch(/Domain=/i);
  });
});
