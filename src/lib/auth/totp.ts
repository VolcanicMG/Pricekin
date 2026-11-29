import 'server-only';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, seal } from '@/lib/crypto/secrets';
import { query, type Db } from '@/lib/db';

// H4c: RFC 6238, SHA1, 6 digits, 30 s, ±1 step.
const PERIOD = 30;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_COUNT = 10;

/** RFC 4648 base32, no padding. */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let val = 0;
  let out = '';
  for (const b of buf) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

/** RFC 4648 base32 decode (case/space/padding tolerant); throws on other characters. */
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let val = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * RFC 4226 HOTP over HMAC-SHA1 for time step `step` (RFC 6238 T).
 * @returns Zero-padded `digits`-digit code.
 */
export function hotp(key: Buffer, step: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1]! & 0xf;
  const bin = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** Current RFC 6238 time step. */
export const currentStep = (nowMs = Date.now()): number => Math.floor(nowMs / 1000 / PERIOD);

/**
 * Matches a 6-digit code within ±1 step, constant-time per candidate.
 * @returns The matched absolute step, or null.
 */
export function matchStep(secretB32: string, code: string, nowMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const now = currentStep(nowMs);
  let hit: number | null = null;
  for (const s of [now - 1, now, now + 1]) {
    if (timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(code))) hit = s;
  }
  return hit;
}

/** Atomically records `step` as used; false if it (or a later one) already was (replay). */
export async function consumeStep(userId: string, step: number, db?: Db): Promise<boolean> {
  const r = await query(
    'update users set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2) returning id',
    [userId, step],
    db,
  );
  return r.length > 0;
}

const normRecovery = (code: string) => code.toUpperCase().replace(/[\s-]/g, '');
/** sha256 of a normalized recovery code (80-bit random codes; a keyed hash would die on APP_KEY rotation). */
export const hashRecoveryCode = (code: string): Buffer => createHash('sha256').update(normRecovery(code)).digest();

/** 10 fresh codes, `XXXX-XXXX-XXXX-XXXX` base32 (80 bits each), plus their hashes for storage. */
export function newRecoveryCodes(): { codes: string[]; hashes: Buffer[] } {
  const codes = Array.from({ length: RECOVERY_COUNT }, () => base32Encode(randomBytes(10)).match(/.{4}/g)!.join('-'));
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

/** Atomically removes one matching recovery code; true if it existed (single use). */
export async function consumeRecoveryCode(userId: string, code: string, db?: Db): Promise<boolean> {
  if (normRecovery(code).length !== 16) return false;
  const h = hashRecoveryCode(code);
  const r = await query(
    'update users set recovery_codes_hash = array_remove(recovery_codes_hash, $2) where id = $1 and $2 = any(recovery_codes_hash) returning id',
    [userId, h],
    db,
  );
  return r.length > 0;
}

/**
 * Checks a second factor for a user with TOTP enabled: a 6-digit code (consumed via
 * `totp_last_step`) or, when `allowRecovery`, a single-use recovery code.
 */
export async function checkSecondFactor(
  user: { id: string; totp_secret_enc: Buffer | null },
  code: string | undefined,
  o: { allowRecovery: boolean },
): Promise<boolean> {
  if (!code || !user.totp_secret_enc) return false;
  if (/^\d{6}$/.test(code)) {
    const step = matchStep(open(user.totp_secret_enc, `totp|${user.id}`), code);
    return step !== null && consumeStep(user.id, step);
  }
  return o.allowRecovery && consumeRecoveryCode(user.id, code);
}

/** otpauth:// URI for authenticator apps. */
export const otpauthUri = (secretB32: string, email: string): string =>
  `otpauth://totp/${encodeURIComponent(`Pricekin:${email}`)}?secret=${secretB32}&issuer=Pricekin&algorithm=SHA1&digits=6&period=${PERIOD}`;

/**
 * Starts (or restarts) enrollment while TOTP is off: stores a fresh sealed secret with
 * `totp_enabled=false`. Rebinding an enabled TOTP goes through DELETE or scripts/reset-totp.ts.
 * @returns The otpauth URI and secret text (H4c), or null if TOTP is already enabled.
 */
export async function startEnrollment(userId: string, email: string): Promise<{ otpauthUri: string; secret: string } | null> {
  const secret = base32Encode(randomBytes(20));
  const r = await query('update users set totp_secret_enc = $2 where id = $1 and not totp_enabled returning id', [userId, seal(secret, `totp|${userId}`)]);
  return r.length ? { otpauthUri: otpauthUri(secret, email), secret } : null;
}

/**
 * Confirms enrollment: verifies the first code against the pending secret, enables TOTP, marks the
 * step used and replaces the recovery codes. Session revocation is the caller's job.
 * @param db Transaction client (the row is locked).
 * @returns The plaintext recovery codes (shown once), or null if nothing is pending or the code is bad.
 */
export async function confirmEnrollment(userId: string, code: string, db: Db): Promise<string[] | null> {
  const [u] = await query<{ totp_secret_enc: Buffer | null; totp_enabled: boolean }>(
    'select totp_secret_enc, totp_enabled from users where id = $1 for update',
    [userId],
    db,
  );
  if (!u?.totp_secret_enc || u.totp_enabled) return null;
  const step = matchStep(open(u.totp_secret_enc, `totp|${userId}`), code);
  if (step === null) return null;
  const { codes, hashes } = newRecoveryCodes();
  await query('update users set totp_enabled = true, totp_last_step = $2, recovery_codes_hash = $3 where id = $1', [userId, step, hashes], db);
  return codes;
}
