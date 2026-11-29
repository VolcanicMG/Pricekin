import 'server-only';
import { audit } from '@/lib/audit/audit';
import { randomBytes } from 'node:crypto';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { clearFailures, reserveAttempt } from './lockout';
import { verifyPassword } from './password';
import { hashToken, sessionCookie, sessionToken } from './session';
import { checkSecondFactor } from './totp';

/** The users columns credential checks need. */
export type CredUser = { id: string; email: string; role: 'admin' | 'member'; password_hash: string; totp_enabled: boolean; totp_secret_enc: Buffer | null };

/**
 * Race guard for anything verified against a row read before a slow hash: inside the session/change
 * transaction, locks the user and requires the same status, password hash and TOTP state + secret (N7).
 * @throws `err` (the caller's generic failure) when the account changed meanwhile.
 */
export async function assertUserUnchanged(
  u: { id: string; password_hash: string; totp_enabled: boolean; totp_secret_enc: Buffer | null },
  c: Db,
  err: () => HttpError,
): Promise<void> {
  const [now] = await query<{ status: string; password_hash: string | null; totp_enabled: boolean; totp_secret_enc: Buffer | null }>(
    'select status, password_hash, totp_enabled, totp_secret_enc from users where id = $1 for update',
    [u.id],
    c,
  );
  const sameSecret = now?.totp_secret_enc && u.totp_secret_enc ? now.totp_secret_enc.equals(u.totp_secret_enc) : !now?.totp_secret_enc && !u.totp_secret_enc;
  if (!now || now.status !== 'active' || now.password_hash !== u.password_hash || now.totp_enabled !== u.totp_enabled || !sameSecret) throw err();
}

/**
 * Re-proves presence for a signed-in user (H4d): current password, plus a TOTP or recovery code when
 * TOTP is enabled. Lockout runs first and failures count (H3b).
 * @returns The user row on success.
 * @throws 423 `locked`, or 403 `step_up_required` on bad credentials.
 */
export async function verifyCredentials(userId: string, ipPrefix: string, c: { password: string; code?: string }): Promise<CredUser> {
  await reserveAttempt(userId, ipPrefix, { userId });
  const [u] = await query<CredUser>(
    "select id, email, role, password_hash, totp_enabled, totp_secret_enc from users where id = $1 and status = 'active'",
    [userId],
  );
  const ok =
    !!u && (await verifyPassword(c.password, u.password_hash)) && (!u.totp_enabled || (await checkSecondFactor(u, c.code, { allowRecovery: true })));
  if (!ok) {
    throw new HttpError('step_up_required', 403, 'invalid credentials');
  }
  await clearFailures(userId, ipPrefix);
  return u!;
}

/**
 * POST /api/auth/step-up: verifies credentials, stamps `step_up_at` (valid 5 min) and rotates the
 * session token in place (H4: privilege change). Lifetime, id and device metadata are kept.
 * @returns Set-Cookie for the new token; the old one is dead.
 */
export async function stepUp(req: Request, userId: string, ipPrefix: string, creds: { password: string; code?: string }): Promise<string> {
  const u = await verifyCredentials(userId, ipPrefix, creds);
  const old = sessionToken(req);
  if (!old) throw new HttpError('unauthenticated');
  const token = randomBytes(32).toString('base64url');
  await tx(async (c) => {
    await assertUserUnchanged(u, c, () => new HttpError('step_up_required', 403, 'invalid credentials'));
    const r = await query('update sessions set token_hash = $3, step_up_at = now() where token_hash = $1 and user_id = $2 returning id', [hashToken(old), userId, hashToken(token)], c);
    if (!r.length) throw new HttpError('unauthenticated');
    await audit({ action: 'auth.step_up', actorId: userId, ipPrefix }, c);
  });
  return sessionCookie(token);
}
