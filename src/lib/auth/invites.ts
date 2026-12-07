import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { InviteKind, InviteRow, MintInvite, RevokeInvitesBy, Session } from '@/lib/types';
import { joinGroup } from './seams';

const MAX_TTL_DAYS = 14;

/** sha256 of a raw invite token; only the hash is stored (S6). */
export const hashInvite = (token: string): Buffer => createHash('sha256').update(token).digest();

/** The link shown once at mint: the token rides in the fragment so it never reaches logs. */
export const inviteUrl = (token: string): string => `${process.env.APP_ORIGIN}/invite#${token}`;

type Row = {
  token_hash: Buffer; kind: InviteKind; group_id: string | null; group_name: string | null; email: string | null;
  created_by: string; creator_name: string; max_uses: number; uses: number; expires_at: Date; created_at: Date; revoked_at: Date | null;
};

const toInviteRow = (r: Row): InviteRow => ({
  id: r.token_hash.toString('hex'),
  kind: r.kind,
  groupId: r.group_id,
  groupName: r.group_name,
  email: r.email,
  createdBy: { id: r.created_by, displayName: r.creator_name },
  maxUses: r.max_uses,
  uses: r.uses,
  expiresAt: r.expires_at.toISOString(),
  createdAt: r.created_at.toISOString(),
  revokedAt: r.revoked_at?.toISOString() ?? null,
});

/**
 * Mints an invite (single-use, 7 days by default; ≤25 uses, ≤14 days). Callers authorize first
 * (admins for account invites, group admins for group invites).
 * @returns The raw token (show once via `inviteUrl`) and the stored row.
 */
export const mintInvite: MintInvite = async (i, db) => {
  const maxUses = i.maxUses ?? 1;
  const ttl = i.ttlDays ?? 7;
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 25) throw new HttpError('bad_request', 400, 'maxUses must be 1..25');
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_DAYS) throw new HttpError('bad_request', 400, 'ttlDays must be 1..14');
  if ((i.kind === 'group') !== !!i.groupId) throw new HttpError('bad_request', 400, 'group invites need a group');
  const token = randomBytes(32).toString('base64url');
  const [row] = await query<Row>(
    `with ins as (
       insert into invites (token_hash, kind, group_id, created_by, email, max_uses, expires_at, password_hash)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7), $8) returning *)
     select ins.*, g.name as group_name, u.display_name as creator_name
       from ins join users u on u.id = ins.created_by left join groups g on g.id = ins.group_id`,
    [hashInvite(token), i.kind, i.groupId, i.createdBy, i.email ?? null, maxUses, ttl, i.passwordHash ?? null],
    db,
  );
  return { token, row: toInviteRow(row!) };
};

/** Revokes a user's unrevoked invites, for one group or all (suspend, leave, deletion). */
export const revokeInvitesBy: RevokeInvitesBy = async (i, db) => {
  await query(
    'update invites set revoked_at = now() where created_by = $1 and revoked_at is null and ($2::uuid is null or group_id = $2)',
    [i.createdBy, i.groupId ?? null],
    db,
  );
};

const USABLE = 'revoked_at is null and expires_at > now() and uses < max_uses';

/**
 * Atomically takes one use of a valid invite (inside the caller's transaction).
 * @returns The invite, or null if it is unknown, expired, revoked or used up.
 */
export async function consumeInvite(token: string, db: Db): Promise<{ token_hash: Buffer; kind: InviteKind; group_id: string | null; email: string | null } | null> {
  const [r] = await query<{ token_hash: Buffer; kind: InviteKind; group_id: string | null; email: string | null }>(
    `update invites set uses = uses + 1 where token_hash = $1 and ${USABLE} returning token_hash, kind, group_id, email`,
    [hashInvite(token)],
    db,
  );
  return r ?? null;
}

/**
 * POST /api/invites/redeem. Signed out: describes the invite for the signup page (`needsPassword` for account invites). Signed in (active,
 * enrolled) with a group invite: joins via wishlist's `joinGroup`, consuming one use.
 * @throws 400 `invalid_invite` for any unusable token (one generic answer).
 */
export async function redeemInvite(token: string, session: Session | null): Promise<{ kind: InviteKind; groupName?: string; needsAccount: boolean; needsPassword?: true }> {
  const [r] = await query<{ kind: InviteKind; group_id: string | null; group_name: string | null }>(
    `select i.kind, i.group_id, g.name as group_name from invites i left join groups g on g.id = i.group_id
      where i.token_hash = $1 and ${USABLE}`,
    [hashInvite(token)],
  );
  if (!r) throw new HttpError('invalid_invite');
  const info = { kind: r.kind, ...(r.group_name ? { groupName: r.group_name } : {}) };
  // v0.27: account invites ask for the admin-set password on the signup form (checked in signup, never here)
  if (!session) return { ...info, needsAccount: true, ...(r.kind === 'account' ? { needsPassword: true as const } : {}) };
  if (session.totpPending) throw new HttpError('totp_enroll_required');
  if (r.kind !== 'group') throw new HttpError('invalid_invite');
  await tx(async (c) => {
    const used = await consumeInvite(token, c);
    if (!used?.group_id) throw new HttpError('invalid_invite');
    if (used.email && !(await query('select 1 from users where id = $1 and email = $2', [session.userId, used.email], c)).length) {
      throw new HttpError('invalid_invite');
    }
    await joinGroup(session.userId, used.group_id, c);
  });
  return { ...info, needsAccount: false };
}
