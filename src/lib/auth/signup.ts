import 'server-only';
import { audit } from '@/lib/audit/audit';
import { hmacAll } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { consumeInvite } from './invites';
import { hashPassword } from './password';
import { rotateSession } from './session';
import { needsSetup } from './setup';

const PENDING_CAP = 50;

/** Keyed fingerprint of an email, recorded when an account is deleted so it can't be re-registered. */
export const emailFingerprint = (email: string): string[] => hmacAll(`email|${email.trim().toLowerCase()}`).map((b) => b.toString('hex'));

/**
 * POST /api/auth/signup. Account invite → active + session; group invite → pending with
 * `invited_via`; no invite → `approval` mode only (pending, ≤50 live pending) else `invalid_invite`.
 * Pending users never get a session. Deleted emails can't come back. Hashing happens before the
 * transaction; the invite use is consumed atomically inside it.
 * @returns `status` plus, for active accounts, the session cookie.
 */
export async function signup(
  req: Request,
  b: { email: string; displayName: string; password: string; inviteToken?: string },
  ctx: { ipPrefix: string },
): Promise<{ status: 'active' | 'pending'; cookie?: string }> {
  if (await needsSetup()) throw new HttpError('not_found');
  const hash = await hashPassword(b.password);
  const [deleted] = await query(
    "select 1 from audit_log where action = 'user.delete' and meta->>'emailFp' = any($1) limit 1",
    [emailFingerprint(b.email)],
  );
  const res = await tx(async (c) => {
    let status: 'active' | 'pending' = 'pending';
    let via: Buffer | null = null;
    let open = false;
    if (b.inviteToken !== undefined) {
      const inv = await consumeInvite(b.inviteToken, c);
      if (!inv || (inv.email && inv.email.toLowerCase() !== b.email.toLowerCase())) throw new HttpError('invalid_invite');
      if (inv.kind === 'account') status = 'active';
      else via = inv.token_hash;
    } else {
      const [m] = await query<{ value: string }>("select value from app_settings where key = 'registration_mode'", [], c);
      if (m?.value !== 'approval') throw new HttpError('invalid_invite');
      open = true;
      await query("select pg_advisory_xact_lock(hashtext('pricekin:signup-pending'))", [], c);
      const [n] = await query<{ n: number }>(
        "select count(*)::int as n from users where status = 'pending' and invited_via is null and created_at > now() - interval '7 days'",
        [],
        c,
      );
      if (n!.n >= PENDING_CAP) throw new HttpError('conflict', 409, 'sign-ups are temporarily full, try again later');
    }
    // Open signups answer the same for taken emails (no enumeration); invite signups say so.
    if (deleted) {
      if (open) return { status: 'pending' as const, id: null };
      throw new HttpError('conflict', 409, 'email unavailable');
    }
    const [u] = await query<{ id: string }>(
      `insert into users (email, display_name, password_hash, status, invited_via) values ($1, $2, $3, $4, $5)
       on conflict (email) do nothing returning id`,
      [b.email, b.displayName, hash, status, via],
      c,
    );
    if (!u) {
      if (open) return { status: 'pending' as const, id: null };
      throw new HttpError('conflict', 409, 'email unavailable');
    }
    await audit({ action: 'user.signup', actorId: u.id, ipPrefix: ctx.ipPrefix, target: u.id, meta: { status, viaInvite: b.inviteToken !== undefined } }, c);
    const cookie = status === 'active' ? (await rotateSession(req, u.id, { ipPrefix: ctx.ipPrefix }, c)).cookie : undefined;
    return { status, id: u.id, cookie };
  });
  return { status: res.status, ...(res.cookie ? { cookie: res.cookie } : {}) };
}
