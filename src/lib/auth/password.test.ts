import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '@/lib/http/errors';
import { COMMON_PASSWORDS } from './commonPasswords';
import { __setScryptCostForTests, hashPassword, passwordProblem, verifyDecoy, verifyPassword } from './password';

afterEach(() => __setScryptCostForTests());

describe('password hashing (H3)', () => {
  it('uses production params by default: scrypt N=2^17 r=8 p=1, 16-byte salt, versioned string', async () => {
    const h = await hashPassword('correct horse battery staple');
    const [algo, ver, logN, r, p, salt, key] = h.split('$');
    expect([algo, ver, logN, r, p]).toEqual(['scrypt', '1', '17', '8', '1']);
    expect(Buffer.from(salt!, 'base64url')).toHaveLength(16);
    expect(Buffer.from(key!, 'base64url')).toHaveLength(32);
    expect(await verifyPassword('correct horse battery staple', h)).toBe(true);
    expect(await verifyPassword('correct horse battery stapl', h)).toBe(false);
  });

  it('a cheap test hash records its N and still verifies after the cost changes back', async () => {
    __setScryptCostForTests(10);
    const h = await hashPassword('pw-long-enough-1');
    expect(h.startsWith('scrypt$1$10$8$1$')).toBe(true);
    __setScryptCostForTests();
    expect(await verifyPassword('pw-long-enough-1', h)).toBe(true);
  });

  it('salts every hash and treats malformed or out-of-range hashes as a non-match', async () => {
    __setScryptCostForTests(10);
    expect(await hashPassword('same-password-x')).not.toBe(await hashPassword('same-password-x'));
    for (const bad of ['', 'x', 'scrypt$1$30$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '$argon2id$v=19$m=1']) {
      expect(await verifyPassword('anything', bad)).toBe(false);
    }
  });

  it('semaphore: 2 running + 16 queued, the next caller gets 503 busy with Retry-After at once', async () => {
    __setScryptCostForTests(8);
    const calls = Array.from({ length: 18 }, () => hashPassword('pw-long-enough-1'));
    const over = hashPassword('pw-long-enough-1');
    await expect(over).rejects.toMatchObject({ code: 'busy', status: 503, headers: { 'Retry-After': '2' } });
    await expect(over).rejects.toBeInstanceOf(HttpError);
    expect(await Promise.all(calls)).toHaveLength(18);
    // Slots are released: a later call succeeds.
    await expect(hashPassword('pw-long-enough-1')).resolves.toMatch(/^scrypt\$1\$8\$/);
  });

  it('the decoy always fails but costs a real verify', async () => {
    __setScryptCostForTests(14);
    await verifyDecoy('warm-up-password'); // builds the decoy hash
    const real = await hashPassword('real-password-12');
    const t0 = performance.now();
    await verifyPassword('wrong-password-1', real);
    const tReal = performance.now() - t0;
    const t1 = performance.now();
    expect(await verifyDecoy('real-password-12')).toBe(false);
    const tDecoy = performance.now() - t1;
    expect(tDecoy).toBeGreaterThan(tReal * 0.5);
  });
});

describe('password policy (H3)', () => {
  it('needs 12..256 chars, rejects common passwords and one-note strings', () => {
    expect(passwordProblem('short')).toMatch(/at least 12/);
    expect(passwordProblem('x'.repeat(257))).toMatch(/at most 256/);
    expect(passwordProblem('Password1234')).toMatch(/common/);
    expect(passwordProblem('qwertyuiop123')).toMatch(/common/);
    expect(passwordProblem('aaaaaaaaaaaaaa')).toMatch(/common/);
    expect(passwordProblem('ababababababab')).toMatch(/common/);
    expect(passwordProblem('violet-tram-41-orbit')).toBeNull();
  });

  it('bundles a few hundred to a few thousand entries, all ≥12 chars', () => {
    expect(COMMON_PASSWORDS.size).toBeGreaterThan(300);
    expect(COMMON_PASSWORDS.size).toBeLessThan(10000);
    for (const p of COMMON_PASSWORDS) expect(p.length).toBeGreaterThanOrEqual(12);
  });
});
