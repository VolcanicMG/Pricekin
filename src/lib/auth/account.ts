import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { getTotpPolicy, totpPolicyCovers } from '@/lib/admin/settings';
import { audit } from '@/lib/audit/audit';
import { hmac, hmacAll } from '@/lib/crypto/secrets';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { Me, Session } from '@/lib/types';
import { revokeInvitesBy } from './invites';
import { clearFailures, reserveAttempt, unlockUser } from './lockout';
import { hashPassword } from './password';
import { createSession, revokeAllSessions } from './session';
import { emailFingerprint } from './signup';
import { assertUserUnchanged, verifyCredentials } from './stepup';
import { confirmEnrollment, newRecoveryCodes, startEnrollment } from './totp';
import { deleteManualForUser, eraseWishlistData, leaveAllGroups, removeAllItemsForUser } from './seams';

const RESET_TTL_S = 24 * 3600;
let zones: Set<string> | null = null;

/** IANA zones accepted for `users.tz` (plus UTC, which `Intl` lists only as an alias). */
export const isTimeZone = (tz: string): boolean => (zones ??= new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])).has(tz);

/** GET /api/me. */
export async function getMe(s: Session): Promise<Me> {
  const [u] = await query<{ id: string; email: string; display_name: string; role: Me['role']; tz: string; totp_enabled: boolean; created_at: Date; birthday: string | null; birthday_shared: boolean }>(
    'select id, email, display_name, role, tz, totp_enabled, created_at, birthday, birthday_shared from users where id = $1',
    [s.userId],
  );
  if (!u) throw new HttpError('unauthenticated');
  return {
    id: u.id, email: u.email, displayName: u.display_name, role: u.role, tz: u.tz, totpEnabled: u.totp_enabled,
    totpPending: s.totpPending, totpRequired: totpPolicyCovers(await getTotpPolicy(), u.role), stepUpAt: s.stepUpAt?.toISOString() ?? null, createdAt: u.created_at.toISOString(),
    birthday: u.birthday, birthdayShared: u.birthday_shared,
  };
}

/** v0.30: a `MM-DD` birthday that exists in a leap year (Feb 29 allowed). */
export const isBirthday = (s: string): boolean => {
  if (!/^\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`2000-${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(5, 10) === s;
};

/** PATCH /api/me (display name, tz; v0.30 birthday `MM-DD` or null to clear, and whether groups see it). */
export async function updateMe(userId: string, p: { displayName?: string; tz?: string; birthday?: string | null; birthdayShared?: boolean }): Promise<void> {
  if (p.tz !== undefined && !isTimeZone(p.tz)) throw new HttpError('bad_request', 400, 'tz: unknown time zone');
  if (p.birthday != null && !isBirthday(p.birthday)) throw new HttpError('bad_request', 400, 'birthday: expected MM-DD');
  await query(
    `update users set display_name = coalesce($2, display_name), tz = coalesce($3, tz),
            birthday = case when $4 then $5 else birthday end,
            birthday_shared = case when $4 and $5::text is null then false else coalesce($6, birthday_shared) end
      where id = $1`,
    [userId, p.displayName ?? null, p.tz ?? null, p.birthday !== undefined, p.birthday ?? null, p.birthdayShared ?? null],
  );
}

/**
 * DELETE /api/me (v0.3): anonymize, never hard delete. Same response whatever the grab state (A3).
 * Wishlist removes items and memberships inside the same transaction.
 */
export async function deleteAccount(userId: string, ipPrefix: string): Promise<void> {
  await tx(async (c) => {
    // Lock the active admins first (same order as admin role/status changes) so two can't both leave.
    const admins = await query<{ id: string }>("select id from users where role = 'admin' and status = 'active' order by id for update", [], c);
    const [u] = await query<{ owner: boolean }>("select owner from users where id = $1 and status <> 'deleted' for update", [userId], c);
    if (!u) throw new HttpError('unauthenticated');
    if (u.owner) throw new HttpError('conflict', 409, 'the owner cannot delete their account');
    if (admins.length === 1 && admins[0]!.id === userId) throw new HttpError('conflict', 409, 'the last admin cannot delete their account');
    await eraseAccount(userId, userId, ipPrefix, c);
  });
  await unlockUser(userId);
}

/**
 * The one deletion path (self-delete v0.3, admin delete v0.29): anonymizes the account row and removes or
 * anonymizes everything the user owns, in the caller's transaction. The caller has already locked and checked the
 * row. Grabs stay (as "Former member") so fellow contributors' totals hold (A3). Audits `user.delete` (self) or
 * `user.admin_delete` (an admin), each with the email fingerprint that blocks re-registration. The caller runs
 * `unlockUser(userId)` after commit.
 */
export async function eraseAccount(userId: string, actorId: string, ipPrefix: string, c: Db): Promise<void> {
  const [u] = await query<{ email: string }>('select email from users where id = $1', [userId], c);
  await query(
    `update users set status = 'deleted', email = 'deleted+' || id || '@invalid', display_name = 'Former member',
       password_hash = null, totp_secret_enc = null, totp_enabled = false, totp_last_step = null, recovery_codes_hash = null,
         birthday = null, birthday_shared = false
     where id = $1`,
    [userId],
    c,
  );
  await revokeAllSessions(userId, c);
  await query('delete from push_subscriptions where user_id = $1', [userId], c);
  await query('delete from known_prefixes where user_id = $1', [userId], c);
  // v0.29: tracked pages (the shared listing and its price history stay in the catalog)
  await query('delete from listing_trackers where user_id = $1', [userId], c);
  // v0.30: their "Add another store" links and link previews
  await query('delete from user_store_links where user_id = $1', [userId], c);
  await query('delete from link_previews where user_id = $1', [userId], c);
  // v0.31: their AI store look-ups and suggestions
  await query('delete from store_searches where user_id = $1', [userId], c);
  await revokeInvitesBy({ createdBy: userId }, c);
  await removeAllItemsForUser(userId, c);
  await leaveAllGroups(userId, c);
  await deleteManualForUser(userId, c);
  await eraseWishlistData(userId, u!.email, c);
  const action = actorId === userId ? 'user.delete' : 'user.admin_delete';
  await audit({ action, actorId, ipPrefix, target: userId, meta: { emailFp: emailFingerprint(u!.email)[0] } }, c);
}

/** Sets a new password hash, bumps `password_changed_at` (kills older sessions in `getSession`) and revokes all sessions. */
async function setPassword(userId: string, hash: string, c: Db): Promise<void> {
  await query('update users set password_hash = $2, password_changed_at = clock_timestamp() where id = $1', [userId, hash], c);
  await revokeAllSessions(userId, c);
}

/**
 * Logged-in password change: re-proves password (+ TOTP), revokes every session and issues a fresh one.
 * @returns Set-Cookie for the new session.
 */
export async function changePassword(
  userId: string,
  b: { currentPassword: string; newPassword: string; code?: string },
  ctx: { ipPrefix: string; ua: string | null },
): Promise<string> {
  const u = await verifyCredentials(userId, ctx.ipPrefix, { password: b.currentPassword, code: b.code });
  const hash = await hashPassword(b.newPassword);
  const cookie = await tx(async (c) => {
    await assertUserUnchanged(u, c, () => new HttpError('step_up_required', 403, 'invalid credentials'));
    await setPassword(userId, hash, c);
    await audit({ action: 'auth.password_change', actorId: userId, ipPrefix: ctx.ipPrefix, target: userId }, c);
    return (await createSession(userId, { ipPrefix: ctx.ipPrefix, ua: ctx.ua }, c)).cookie;
  });
  return cookie;
}

const resetMac = (userId: string, exp: number, pwHash: string) => `reset|${userId}|${exp}|${pwHash}`;

/**
 * Single-use password reset token (no table needed): `<userId>.<exp>.<mac>` where the HMAC covers the
 * user's current password hash, so the first use (new hash) invalidates every outstanding link.
 * @returns The token, or null if the user isn't active.
 */
export async function issueResetToken(userId: string): Promise<string | null> {
  const [u] = await query<{ password_hash: string }>("select password_hash from users where id = $1 and status = 'active'", [userId]);
  if (!u) return null;
  const exp = Math.floor(Date.now() / 1000) + RESET_TTL_S;
  return `${userId}.${exp}.${hmac(resetMac(userId, exp, u.password_hash)).toString('base64url')}`;
}

/** The link an admin or the CLI hands over (token in the fragment, page `/reset`). */
export const resetUrl = (token: string): string => `${process.env.APP_ORIGIN}/reset#${token}`;

/**
 * POST /api/auth/password {token,newPassword}: verifies the reset token under the row lock, sets the
 * password, revokes all sessions and clears lockouts. No session is issued (log in afterwards).
 */
export async function consumeResetToken(token: string, newPassword: string, ipPrefix: string): Promise<void> {
  const bad = () => new HttpError('bad_request', 400, 'invalid or expired reset link');
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{10})\.([\w-]{43})$/.exec(token);
  if (!m || Number(m[2]) < Date.now() / 1000) throw bad();
  const [userId, exp, mac] = [m[1]!, Number(m[2]), Buffer.from(m[3]!, 'base64url')];
  const valid = (pwHash: string) => hmacAll(resetMac(userId, exp, pwHash)).some((k) => timingSafeEqual(k, mac));
  const current = async (c?: Db) =>
    (await query<{ password_hash: string }>(`select password_hash from users where id = $1 and status = 'active'${c ? ' for update' : ''}`, [userId], c))[0];
  const pre = await current();
  if (!pre || !valid(pre.password_hash)) throw bad();
  const hash = await hashPassword(newPassword);
  await tx(async (c) => {
    const u = await current(c);
    if (!u || !valid(u.password_hash)) throw bad();
    await setPassword(userId, hash, c);
    await audit({ action: 'auth.password_reset', actorId: userId, ipPrefix, target: userId }, c);
  });
  await unlockUser(userId);
}

/**
 * POST /api/auth/totp (no body): starts enrollment. Always needs a fresh step-up (H4d), even for a
 * policy-pending session, so a stolen cookie alone can't bind an attacker's authenticator. TOTP must be off.
 */
export async function beginTotp(s: Session, stepUpFresh: boolean): Promise<{ otpauthUri: string; secret: string }> {
  if (!stepUpFresh) throw new HttpError('step_up_required');
  const [u] = await query<{ email: string }>('select email from users where id = $1', [s.userId]);
  const out = u && (await startEnrollment(s.userId, u.email));
  if (!out) throw new HttpError('conflict', 409, 'TOTP is already enabled');
  return out;
}

/**
 * POST /api/auth/totp {code}: confirms enrollment, revokes every session (TOTP change) and issues a
 * fresh, non-pending one. A bad code counts toward lockout.
 * @returns Recovery codes (shown once) and the new session cookie.
 */
export async function finishTotp(userId: string, code: string, ctx: { ipPrefix: string; ua: string | null }): Promise<{ recoveryCodes: string[]; cookie: string }> {
  await reserveAttempt(userId, ctx.ipPrefix, { userId });
  const out = await tx(async (c) => {
    const recoveryCodes = await confirmEnrollment(userId, code, c);
    if (!recoveryCodes) return null;
    await revokeAllSessions(userId, c);
    await audit({ action: 'auth.totp_enable', actorId: userId, ipPrefix: ctx.ipPrefix, target: userId }, c);
    return { recoveryCodes, cookie: (await createSession(userId, { ipPrefix: ctx.ipPrefix, ua: ctx.ua }, c)).cookie };
  });
  if (!out) {
    throw new HttpError('bad_request', 400, 'invalid code');
  }
  await clearFailures(userId, ctx.ipPrefix);
  return out;
}

/**
 * Turns TOTP off and revokes every session. The API refuses it while the TOTP policy covers the user;
 * scripts/reset-totp.ts uses it for anyone.
 */
export async function clearTotp(userId: string, db?: Db): Promise<void> {
  await query(
    'update users set totp_secret_enc = null, totp_enabled = false, totp_last_step = null, recovery_codes_hash = null where id = $1',
    [userId],
    db,
  );
  await revokeAllSessions(userId, db);
}

/**
 * DELETE /api/auth/totp (step-up): allowed unless the TOTP policy covers the user's role (403 `totp_required`).
 * @returns Set-Cookie for a fresh session.
 */
export async function disableTotp(s: Session, ctx: { ipPrefix: string; ua: string | null }): Promise<string> {
  const cookie = await tx(async (c) => {
    // Lock the user before reading the policy: serialises with patchSettings' enrolled-actor check.
    const [u] = await query<{ role: 'admin' | 'member' }>('select role from users where id = $1 for update', [s.userId], c);
    if (!u) throw new HttpError('unauthenticated');
    if (totpPolicyCovers(await getTotpPolicy(c), u.role)) throw new HttpError('totp_required', 403, 'An admin requires two-factor sign-in for your account.');
    await clearTotp(s.userId, c);
    await audit({ action: 'auth.totp_disable', actorId: s.userId, ipPrefix: ctx.ipPrefix, target: s.userId }, c);
    return (await createSession(s.userId, { ipPrefix: ctx.ipPrefix, ua: ctx.ua }, c)).cookie;
  });
  return cookie;
}

/** POST /api/auth/recovery-codes (step-up): replaces all 10 codes. */
export async function regenerateRecoveryCodes(userId: string, ipPrefix: string): Promise<string[]> {
  const { codes, hashes } = newRecoveryCodes();
  await tx(async (c) => {
    const r = await query('update users set recovery_codes_hash = $2 where id = $1 and totp_enabled returning id', [userId, hashes], c);
    if (!r.length) throw new HttpError('bad_request', 400, 'TOTP is not enabled');
    await audit({ action: 'auth.recovery_codes', actorId: userId, ipPrefix, target: userId }, c);
  });
  return codes;
}
