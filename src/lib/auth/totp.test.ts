import { afterAll, describe, expect, it } from 'vitest';
import { seal } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import {
  base32Decode, base32Encode, checkSecondFactor, consumeRecoveryCode, consumeStep, currentStep, hotp, matchStep, newRecoveryCodes, otpauthUri,
} from './totp';

afterAll(() => pool.end());

describe('RFC 6238 / 4226 (H4c)', () => {
  // RFC 6238 Appendix B, SHA1 (8 digits), key = ASCII "12345678901234567890".
  const key = Buffer.from('12345678901234567890');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%i → %s', (t, code) => {
    expect(hotp(key, Math.floor(t / 30), 8)).toBe(code);
  });

  it('RFC 4226 Appendix D HOTP values (6 digits)', () => {
    expect([0, 1, 2, 9].map((c) => hotp(key, c))).toEqual(['755224', '287082', '359152', '520489']);
  });

  it('base32 round-trips (RFC 4648 vectors)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('mzxw6ytboi======').toString()).toBe('foobar');
    expect(() => base32Decode('0189')).toThrow();
  });

  it('accepts ±1 step only and returns the matched step', () => {
    const secret = base32Encode(key);
    const now = 1_700_000_000_000;
    const s = currentStep(now);
    expect(matchStep(secret, hotp(key, s), now)).toBe(s);
    expect(matchStep(secret, hotp(key, s - 1), now)).toBe(s - 1);
    expect(matchStep(secret, hotp(key, s + 1), now)).toBe(s + 1);
    expect(matchStep(secret, hotp(key, s - 2), now)).toBeNull();
    expect(matchStep(secret, '12345', now)).toBeNull();
    expect(matchStep(secret, 'abcdef', now)).toBeNull();
  });

  it('otpauth URI carries the secret and issuer', () => {
    expect(otpauthUri('ABC', 'a@b.c')).toBe('otpauth://totp/Pricekin%3Aa%40b.c?secret=ABC&issuer=Pricekin&algorithm=SHA1&digits=6&period=30');
  });
});

describe('replay + recovery codes (H4c)', () => {
  const user = async () => {
    const [u] = await query<{ id: string }>(
      `insert into users (email, display_name, password_hash, status, totp_enabled) values ('totp' || gen_random_uuid() || '@t.test', 'T', 'x', 'active', true) returning id`,
    );
    return u!.id;
  };

  it('a step can be consumed once, and never an older one', async () => {
    const id = await user();
    expect(await consumeStep(id, 100)).toBe(true);
    expect(await consumeStep(id, 100)).toBe(false);
    expect(await consumeStep(id, 99)).toBe(false);
    expect(await consumeStep(id, 101)).toBe(true);
  });

  it('concurrent use of one code: exactly one wins', async () => {
    const id = await user();
    const r = await Promise.all([consumeStep(id, 500), consumeStep(id, 500), consumeStep(id, 500)]);
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it('checkSecondFactor consumes the TOTP step (login replay fails)', async () => {
    const id = await user();
    const raw = Buffer.from('abcdefghijklmnopqrst');
    const enc = seal(base32Encode(raw), `totp|${id}`);
    await query('update users set totp_secret_enc = $2 where id = $1', [id, enc]);
    const code = hotp(raw, currentStep());
    expect(await checkSecondFactor({ id, totp_secret_enc: enc }, code, { allowRecovery: false })).toBe(true);
    expect(await checkSecondFactor({ id, totp_secret_enc: enc }, code, { allowRecovery: false })).toBe(false);
    // A secret sealed for another user (AAD mismatch) never opens.
    await expect(checkSecondFactor({ id: await user(), totp_secret_enc: enc }, code, { allowRecovery: false })).rejects.toThrow();
  });

  it('10 recovery codes, stored hashed, each single-use', async () => {
    const id = await user();
    const { codes, hashes } = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    await query('update users set recovery_codes_hash = $2 where id = $1', [id, hashes]);
    const [row] = await query<{ recovery_codes_hash: Buffer[] }>('select recovery_codes_hash from users where id = $1', [id]);
    expect(JSON.stringify(row)).not.toContain(codes[0]!.replace(/-/g, ''));
    expect(await consumeRecoveryCode(id, codes[0]!.toLowerCase())).toBe(true);
    expect(await consumeRecoveryCode(id, codes[0]!)).toBe(false);
    expect(await consumeRecoveryCode(id, 'AAAA-AAAA-AAAA-AAAA')).toBe(false);
    const both = await Promise.all([consumeRecoveryCode(id, codes[1]!), consumeRecoveryCode(id, codes[1]!)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    const [left] = await query<{ n: number }>('select cardinality(recovery_codes_hash) as n from users where id = $1', [id]);
    expect(left!.n).toBe(8);
  });
});
