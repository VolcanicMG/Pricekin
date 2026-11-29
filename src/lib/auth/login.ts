import 'server-only';
import { audit } from '@/lib/audit/audit';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { clearFailures, rememberPrefix, reserveAttempt, throttleSubject } from './lockout';
import { verifyDecoy, verifyPassword } from './password';
import { rotateSession } from './session';
import { needsSetup } from './setup';
import { assertUserUnchanged } from './stepup';
import { checkSecondFactor, consumeRecoveryCode } from './totp';

type UserRow = { id: string; role: 'admin' | 'member'; status: string; password_hash: string | null; totp_enabled: boolean; totp_secret_enc: Buffer | null };

const invalid = () => new HttpError('unauthenticated', 401, 'invalid email or password');

/**
 * POST /api/auth/login (`code`) and /api/auth/recovery (`recoveryCode`). Order (H3): setup gate →
 * attempt reservation (lockout/delay, P8-1) → one scrypt verify (decoy for unknown/inactive accounts) →
 * second factor. Every attempt counts until a success clears it (H3b). Admins without TOTP get a `totp_pending` session (enrollment only).
 * @returns The rotated session's Set-Cookie value.
 * @throws 404 before setup, 423 `locked`, 429 `rate_limited`, 401 `unauthenticated` (generic) or 401 `totp_code_required`.
 */
export async function login(
  req: Request,
  b: { email: string; password: string; code?: string; recoveryCode?: string },
  ctx: { ipPrefix: string },
): Promise<string> {
  if (await needsSetup()) throw new HttpError('not_found');
  const [u] = await query<UserRow>(
    'select id, role, status, password_hash, totp_enabled, totp_secret_enc from users where email = $1',
    [b.email],
  );
  const subject = throttleSubject(u?.id ?? null, b.email);
  await reserveAttempt(subject, ctx.ipPrefix, { userId: u?.id ?? null });
  const live = u && u.status === 'active' && u.password_hash ? u : null;
  const ok = live ? await verifyPassword(b.password, live.password_hash!) : await verifyDecoy(b.password);
  // The reservation already counted this attempt; failures just answer.
  if (!ok || !live) throw invalid();
  const recovery = b.recoveryCode !== undefined;
  if (recovery) {
    if (!live.totp_enabled || !(await consumeRecoveryCode(live.id, b.recoveryCode!))) throw invalid();
  } else if (live.totp_enabled && !(await checkSecondFactor(live, b.code, { allowRecovery: false }))) {
    throw new HttpError('totp_code_required', 401, 'a current authenticator code is required');
  }
  await clearFailures(subject, ctx.ipPrefix);
  return tx(async (c) => {
    // A reset, password change, suspension or TOTP enable that landed during the hash wins.
    await assertUserUnchanged({ id: live.id, password_hash: live.password_hash!, totp_enabled: live.totp_enabled, totp_secret_enc: live.totp_secret_enc }, c, invalid);
    await rememberPrefix(live.id, ctx.ipPrefix, c);
    const s = await rotateSession(req, live.id, { ipPrefix: ctx.ipPrefix, totpPending: live.role === 'admin' && !live.totp_enabled }, c);
    await audit({ action: recovery ? 'auth.login_recovery' : 'auth.login', actorId: live.id, ipPrefix: ctx.ipPrefix, target: live.id }, c);
    return s.cookie;
  });
}
