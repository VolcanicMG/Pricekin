import 'server-only';
import { audit } from '@/lib/audit/audit';
import { hmacAll } from '@/lib/crypto/secrets';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { consumeInvite, hashInvite } from './invites';
import { hashPassword } from './password';
import { rotateSession } from './session';
import { needsSetup } from './setup';

// Access model + P8-4: ≤50 live pending overall, ≤10 per inviter (pending older than 7 d don't count).
const PENDING_CAP = 50;
const PENDING_PER_INVITER = 10;

/** Keyed fingerprint of an email, recorded when an account is deleted so it can't be re-registered. */
export const emailFingerprint = (email: string): string[] => hmacAll(`email|${email.trim().toLowerCase()}`).map((b) => b.toString('hex'));

const full = () => new HttpError('conflict', 409, 'sign-ups are temporarily full, try again later');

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

type Plan = { status: 'active' | 'pending'; inviter: string | null; open: boolean };

/** Cheap, non-consuming checks that decide the outcome (P8-3: all before scrypt). */
async function plan(b: { email: string; inviteToken?: string }, db?: Db): Promise<Plan> {
  if (b.inviteToken !== undefined) {
    const [inv] = await query<{ kind: 'account' | 'group'; email: string | null; created_by: string }>(
      `select kind, email, created_by from invites
        where token_hash = $1 and revoked_at is null and expires_at > now() and uses < max_uses`,
      [hashInvite(b.inviteToken)],
      db,
    );
    if (!inv || (inv.email && inv.email.toLowerCase() !== b.email.toLowerCase())) throw new HttpError('invalid_invite');
    if (inv.kind === 'account') return { status: 'active', inviter: null, open: false };
    await assertPendingRoom(inv.created_by, db);
    return { status: 'pending', inviter: inv.created_by, open: false };
  }
  const [m] = await query<{ value: string }>("select value from app_settings where key = 'registration_mode'", [], db);
  if (m?.value !== 'approval') throw new HttpError('invalid_invite');
  await assertPendingRoom(null, db);
  return { status: 'pending', inviter: null, open: true };
}

/**
 * POST /api/auth/signup. Account invite → active + session; group invite → pending with
 * `invited_via`; no invite → `approval` mode only (pending) else `invalid_invite`. Pending caps:
 * 50 overall, 10 per inviter. Pending users never get a session. Deleted emails can't come back.
 * Every cheap reject runs before hashing; the invite use is consumed atomically in the transaction,
 * where the caps are re-checked under an advisory lock.
 * @returns `status` plus, for active accounts, the session cookie.
 */
export async function signup(
  req: Request,
  b: { email: string; displayName: string; password: string; inviteToken?: string },
  ctx: { ipPrefix: string },
): Promise<{ status: 'active' | 'pending'; cookie?: string }> {
  if (await needsSetup()) throw new HttpError('not_found');
  const pre = await plan(b);
  const [deleted] = await query(
    "select 1 from audit_log where action = 'user.delete' and meta->>'emailFp' = any($1) limit 1",
    [emailFingerprint(b.email)],
  );
  // Open signups answer the same for taken emails (no enumeration); invite signups say so.
  const taken = (): { status: 'pending' } => {
    if (pre.open) return { status: 'pending' };
    throw new HttpError('conflict', 409, 'email unavailable');
  };
  if (deleted) return taken();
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
    const [u] = await query<{ id: string }>(
      `insert into users (email, display_name, password_hash, status, invited_via) values ($1, $2, $3, $4, $5)
       on conflict (email) do nothing returning id`,
      [b.email, b.displayName, hash, p.status, via],
      c,
    );
    if (!u) return { ...taken(), id: null, cookie: undefined };
    await audit({ action: 'user.signup', actorId: u.id, ipPrefix: ctx.ipPrefix, target: u.id, meta: { status: p.status, viaInvite: b.inviteToken !== undefined } }, c);
    const cookie = p.status === 'active' ? (await rotateSession(req, u.id, { ipPrefix: ctx.ipPrefix }, c)).cookie : undefined;
    return { status: p.status, id: u.id, cookie };
  });
  return { status: res.status, ...(res.cookie ? { cookie: res.cookie } : {}) };
}
