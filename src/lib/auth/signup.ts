import 'server-only';
import { audit } from '@/lib/audit/audit';
import { hmacAll } from '@/lib/crypto/secrets';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { consumeInvite, hashInvite } from './invites';
import { clearFailures, reserveAttempt } from './lockout';
import { hashPassword, verifyPassword } from './password';
import { rotateSession } from './session';
import { needsSetup } from './setup';

// Access model + P8-4: ≤50 live pending overall, ≤10 per inviter (pending older than 7 d don't count).
const PENDING_CAP = 50;
const PENDING_PER_INVITER = 10;

/** Keyed fingerprint of an email, recorded when an account is deleted so it can't be re-registered. */
export const emailFingerprint = (email: string): string[] => hmacAll(`email|${email.trim().toLowerCase()}`).map((b) => b.toString('hex'));

const full = () => new HttpError('conflict', 409, 'sign-ups are temporarily full, try again later');

/** v0.27: wrong invite passwords before the invite is revoked. */
export const INVITE_PASSWORD_MAX_FAILS = 10;

/**
 * v0.27: checks an account invite's password (H3/H3b). Lockout is reserved before scrypt, keyed by the invite and
 * IP prefix (hard lock) and the invite alone (delay); a wrong password counts toward `failed_attempts` and the
 * 10th revokes the invite (a right password resets the count). Wrong password and unusable invite give the same `invalid_invite`.
 */
async function checkInvitePassword(tokenHash: Buffer, stored: string, raw: string | undefined, ipPrefix: string): Promise<void> {
  // shared out of band and pasted, so edge whitespace isn't part of it (trimmed at mint too)
  const pw = raw?.trim();
  if (!pw) throw new HttpError('bad_request', 400, 'invitePassword: required');
  const subject = `inv:${tokenHash.toString('hex')}`;
  await reserveAttempt(subject, ipPrefix, { userId: null });
  if (!(await verifyPassword(pw, stored))) {
    await query(
      `update invites set failed_attempts = failed_attempts + 1,
              revoked_at = case when failed_attempts + 1 >= $2 then coalesce(revoked_at, now()) else revoked_at end
        where token_hash = $1`,
      [tokenHash, INVITE_PASSWORD_MAX_FAILS],
    );
    throw new HttpError('invalid_invite');
  }
  await clearFailures(subject, ipPrefix);
  // others' typos on a shared multi-use invite don't add up to the revoke
  await query('update invites set failed_attempts = 0 where token_hash = $1', [tokenHash]);
}

/** Throws 409 when a new pending account would exceed the overall or per-inviter cap. */
async function assertPendingRoom(inviter: string | null, db?: Db): Promise<void> {
  const [r] = await query<{ total: number; mine: number }>(
    `select count(*)::int as total,
            count(*) filter (where i.created_by = $1)::int as mine
       from users u left join invites i on i.token_hash = u.invited_via
      where u.status = 'pending' and u.created_at > now() - interval '7 days'`,
    [inviter],
    db,
  );
  if (r!.total >= PENDING_CAP || (inviter && r!.mine >= PENDING_PER_INVITER)) throw full();
}

type Plan = { status: 'active' | 'pending'; invite?: { tokenHash: Buffer; passwordHash: string } };

/** Cheap, non-consuming checks that decide the outcome (P8-3: all before scrypt). */
async function plan(b: { email: string; inviteToken?: string }, db?: Db): Promise<Plan> {
  if (b.inviteToken !== undefined) {
    const [inv] = await query<{ token_hash: Buffer; kind: 'account' | 'group'; email: string | null; created_by: string; password_hash: string | null }>(
      `select token_hash, kind, email, created_by, password_hash from invites
        where token_hash = $1 and revoked_at is null and expires_at > now() and uses < max_uses`,
      [hashInvite(b.inviteToken)],
      db,
    );
    if (!inv || (inv.email && inv.email.toLowerCase() !== b.email.toLowerCase())) throw new HttpError('invalid_invite');
    if (inv.kind === 'account') {
      // the 019 check keeps every live account invite passworded; refuse rather than trust a null
      if (!inv.password_hash) throw new HttpError('invalid_invite');
      return { status: 'active', invite: { tokenHash: inv.token_hash, passwordHash: inv.password_hash } };
    }
    await assertPendingRoom(inv.created_by, db);
    return { status: 'pending' };
  }
  const [m] = await query<{ value: string }>("select value from app_settings where key = 'registration_mode'", [], db);
  if (m?.value !== 'approval') throw new HttpError('invalid_invite');
  await assertPendingRoom(null, db);
  return { status: 'pending' };
}

/**
 * POST /api/auth/signup. Account invite (+ its v0.27 password, checked before the account hash) → active + session; group invite → pending with
 * `invited_via`; no invite → `approval` mode only (pending) else `invalid_invite`. Pending caps:
 * 50 overall, 10 per inviter. Pending users never get a session.
 * No enumeration: a taken or deleted email answers `{status:'pending'}` like a fresh pending signup,
 * costs the same single hash, and still spends the invite use (review #4, P11-2).
 * Cheap rejects run before hashing (P8-3); the use is consumed in the transaction, where the caps are
 * re-checked under an advisory lock.
 * @returns `status` plus, for active accounts, the session cookie.
 */
export async function signup(
  req: Request,
  b: { email: string; displayName: string; password: string; inviteToken?: string; invitePassword?: string },
  ctx: { ipPrefix: string },
): Promise<{ status: 'active' | 'pending'; cookie?: string }> {
  if (await needsSetup()) throw new HttpError('not_found');
  const first = await plan(b);
  if (first.invite) await checkInvitePassword(first.invite.tokenHash, first.invite.passwordHash, b.invitePassword, ctx.ipPrefix);
  const hash = await hashPassword(b.password);
  const res = await tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:signup-pending'))", [], c);
    const p = await plan(b, c);
    let via: Buffer | null = null;
    if (b.inviteToken !== undefined) {
      const inv = await consumeInvite(b.inviteToken, c);
      if (!inv) throw new HttpError('invalid_invite');
      if (inv.kind === 'group') via = inv.token_hash;
    }
    const [deleted] = await query(
      "select 1 from audit_log where action in ('user.delete', 'user.admin_delete') and meta->>'emailFp' = any($1) limit 1",
      [emailFingerprint(b.email)],
      c,
    );
    const [u] = deleted
      ? []
      : await query<{ id: string }>(
          `insert into users (email, display_name, password_hash, status, invited_via) values ($1, $2, $3, $4, $5)
           on conflict (email) do nothing returning id`,
          [b.email, b.displayName, hash, p.status, via],
          c,
        );
    // Taken or deleted: commit (the use stays spent), create nothing, answer like a pending signup.
    if (!u) return { status: 'pending' as const };
    await audit({ action: 'user.signup', actorId: u.id, ipPrefix: ctx.ipPrefix, target: u.id, meta: { status: p.status, viaInvite: b.inviteToken !== undefined } }, c);
    const cookie = p.status === 'active' ? (await rotateSession(req, u.id, { ipPrefix: ctx.ipPrefix }, c)).cookie : undefined;
    return { status: p.status, cookie };
  });
  return { status: res.status, ...(res.cookie ? { cookie: res.cookie } : {}) };
}
