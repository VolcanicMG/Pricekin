import 'server-only';
import { audit } from '@/lib/audit/audit';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { clearFailures, enforceThrottle, recordFailure } from './lockout';
import { verifyPassword } from './password';
import { hashToken, sessionToken } from './session';
import { checkSecondFactor } from './totp';

/** The users columns credential checks need. */
export type CredUser = { id: string; email: string; role: 'admin' | 'member'; password_hash: string; totp_enabled: boolean; totp_secret_enc: Buffer | null };

/**
 * Re-proves presence for a signed-in user (H4d): current password, plus a TOTP or recovery code when
 * TOTP is enabled. Lockout runs first and failures count (H3b).
 * @returns The user row on success.
 * @throws 423 `locked`, or 403 `step_up_required` on bad credentials.
 */
export async function verifyCredentials(userId: string, ipPrefix: string, c: { password: string; code?: string }): Promise<CredUser> {
  await enforceThrottle(userId, ipPrefix);
  const [u] = await query<CredUser>(
    "select id, email, role, password_hash, totp_enabled, totp_secret_enc from users where id = $1 and status = 'active'",
    [userId],
  );
  const ok =
    !!u && (await verifyPassword(c.password, u.password_hash)) && (!u.totp_enabled || (await checkSecondFactor(u, c.code, { allowRecovery: true })));
  if (!ok) {
    await recordFailure(userId, ipPrefix, { userId });
    throw new HttpError('step_up_required', 403, 'invalid credentials');
  }
  await clearFailures(userId, ipPrefix);
  return u!;
}

/** POST /api/auth/step-up: verifies credentials and stamps `sessions.step_up_at` (valid 5 min). */
export async function stepUp(req: Request, userId: string, ipPrefix: string, c: { password: string; code?: string }): Promise<void> {
  await verifyCredentials(userId, ipPrefix, c);
  const token = sessionToken(req);
  if (!token) throw new HttpError('unauthenticated');
  await tx(async (c) => {
    await query('update sessions set step_up_at = now() where token_hash = $1 and user_id = $2', [hashToken(token), userId], c);
    await audit({ action: 'auth.step_up', actorId: userId, ipPrefix }, c);
  });
}
