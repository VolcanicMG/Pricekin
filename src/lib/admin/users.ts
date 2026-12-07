import 'server-only';
import { audit } from '@/lib/audit/audit';
import { eraseAccount, issueResetToken, resetUrl } from '@/lib/auth/account';
import { revokeInvitesBy } from '@/lib/auth/invites';
import { unlockUser } from '@/lib/auth/lockout';
import { dropInvitations, joinGroup } from '@/lib/auth/seams';
import { revokeAllSessions } from '@/lib/auth/session';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { notFoundUnless } from '@/lib/http/notFound';
import type { AdminUserRow, InviteKind, Role, UserStatus } from '@/lib/types';

const LIST_MAX = 500;

type Row = {
  id: string; email: string; display_name: string; role: Role; status: UserStatus; totp_enabled: boolean; created_at: Date; owner: boolean;
  last_seen: Date | null; inv_kind: InviteKind | null; group_name: string | null; inv_by: string | null; inv_by_name: string | null;
};

const SELECT = `
  select u.id, u.email, u.display_name, u.role, u.status, u.totp_enabled, u.created_at, u.owner,
         (select max(s.last_seen_at) from sessions s where s.user_id = u.id) as last_seen,
         i.kind as inv_kind, g.name as group_name, i.created_by as inv_by, c.display_name as inv_by_name
    from users u
    left join invites i on i.token_hash = u.invited_via
    left join groups g on g.id = i.group_id
    left join users c on c.id = i.created_by`;

const toRow = (r: Row): AdminUserRow => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  role: r.role,
  status: r.status,
  totpEnabled: r.totp_enabled,
  createdAt: r.created_at.toISOString(),
  lastSeenAt: r.last_seen?.toISOString() ?? null,
  viaInvite: r.inv_kind && r.inv_by ? { kind: r.inv_kind, groupName: r.group_name, createdBy: { id: r.inv_by, displayName: r.inv_by_name ?? '' } } : null,
  owner: r.owner,
});

/** GET /api/admin/users: every non-deleted account, newest first (capped). */
export async function listUsers(): Promise<AdminUserRow[]> {
  const rows = await query<Row>(`${SELECT} where u.status <> 'deleted' order by u.created_at desc, u.id desc limit ${LIST_MAX}`);
  return rows.map(toRow);
}

/** GET /api/admin/users/:id (404 for unknown or deleted). */
export async function getUser(id: string): Promise<AdminUserRow> {
  const [r] = await query<Row>(`${SELECT} where u.id = $1 and u.status <> 'deleted'`, [id]);
  notFoundUnless(r);
  return toRow(r);
}

/**
 * PATCH /api/admin/users/:id: exactly one of `status` / `role`, in one transaction
 * with its audit row. Approve (pending → active) joins the invite's group via wishlist's `joinGroup`;
 * pendings older than 7 days can't be approved. Suspend kills sessions and revokes the user's invites.
 * Role changes revoke the user's sessions (they sign in again; new admins must enroll TOTP).
 * Admins can't change their own status or role, the last active admin can't be removed, and (v0.27) the owner
 * can never be made a member or suspended (409).
 * @param steppedUp Whether the session has a fresh step-up (H4d). Without one, only approving a pending user goes
 *   through; anything else is 403 `step_up_required`.
 */
export async function updateUser(
  actorId: string,
  id: string,
  p: { status?: 'active' | 'suspended'; role?: Role },
  ipPrefix: string,
  steppedUp = true,
): Promise<AdminUserRow> {
  if ((p.status === undefined) === (p.role === undefined)) throw new HttpError('bad_request', 400, 'send exactly one of status or role');
  if (id === actorId) throw new HttpError('conflict', 409, 'you cannot change your own account here');
  await tx(async (c) => {
    // Same lock order as account deletion: active admins, then the target.
    const admins = await query<{ id: string }>("select id from users where role = 'admin' and status = 'active' order by id for update", [], c);
    const [u] = await query<{ role: Role; status: UserStatus; fresh: boolean; invited_via: Buffer | null; owner: boolean }>(
      "select role, status, created_at > now() - interval '7 days' as fresh, invited_via, owner from users where id = $1 and status <> 'deleted' for update",
      [id],
      c,
    );
    notFoundUnless(u);
    // H4d (v0.17): approving a pending sign-up needs no step-up; checked under the row lock so the status can't change under it.
    if (!steppedUp && !(p.status === 'active' && u.status === 'pending')) throw new HttpError('step_up_required');
    if (u.owner && (p.role === 'member' || p.status === 'suspended')) throw new HttpError('conflict', 409, 'the owner is always an admin: they cannot be made a member or suspended');
    const lastAdmin = u.role === 'admin' && u.status === 'active' && admins.length <= 1;
    const log = (action: string, meta: Record<string, unknown> = {}) => audit({ action: `admin.${action}`, actorId, ipPrefix, target: id, meta }, c);
    if (p.status === 'active') {
      if (u.status === 'pending') {
        if (!u.fresh) throw new HttpError('conflict', 409, 'this sign-up expired (older than 7 days)');
        const [inv] = u.invited_via
          ? await query<{ group_id: string | null; revoked: boolean }>('select group_id, revoked_at is not null as revoked from invites where token_hash = $1', [u.invited_via], c)
          : [];
        // A revoked invite still lets the account in, but no longer grants the group (N3).
        const join = !!inv?.group_id && !inv.revoked;
        if (join) await joinGroup(id, inv!.group_id!, c);
        await query("update users set status = 'active' where id = $1", [id], c);
        await log('user_approve', { viaGroupInvite: !!inv?.group_id, joinedGroup: join });
      } else if (u.status === 'suspended') {
        await query("update users set status = 'active' where id = $1", [id], c);
        await log('user_unsuspend');
      }
    } else if (p.status === 'suspended') {
      if (lastAdmin) throw new HttpError('conflict', 409, 'the last admin cannot be suspended');
      if (u.status !== 'suspended') {
        await query("update users set status = 'suspended' where id = $1", [id], c);
        await revokeAllSessions(id, c);
        await revokeInvitesBy({ createdBy: id }, c);
        await dropInvitations({ invitedBy: id }, c);
        await log(u.status === 'pending' ? 'user_reject' : 'user_suspend');
      }
    } else if (p.role && p.role !== u.role) {
      if (u.status !== 'active') throw new HttpError('conflict', 409, 'only active accounts can change role');
      if (lastAdmin) throw new HttpError('conflict', 409, 'the last admin cannot be demoted');
      await query('update users set role = $2 where id = $1', [id, p.role], c);
      await revokeAllSessions(id, c);
      await log('user_role', { role: p.role });
    }
  });
  return getUser(id);
}

/**
 * DELETE /api/admin/users/:id (v0.29, step-up on the route): deletes a suspended account and its data through the
 * same `eraseAccount` as self-delete. Only suspended accounts (Suspend or Reject first); never yourself (use
 * Account), never the owner, never the last active admin; unknown or already deleted → 404.
 */
export async function deleteUser(actorId: string, id: string, ipPrefix: string): Promise<void> {
  if (id === actorId) throw new HttpError('conflict', 409, 'you cannot delete your own account here: use Account → Delete account');
  await tx(async (c) => {
    // Same lock order as updateUser and self-delete: active admins, then the target.
    const admins = await query<{ id: string }>("select id from users where role = 'admin' and status = 'active' order by id for update", [], c);
    const [u] = await query<{ role: Role; status: UserStatus; owner: boolean }>(
      "select role, status, owner from users where id = $1 and status <> 'deleted' for update",
      [id],
      c,
    );
    notFoundUnless(u);
    if (u.owner) throw new HttpError('conflict', 409, 'the owner is always an admin: they cannot be deleted');
    if (u.role === 'admin' && u.status === 'active' && admins.length <= 1) throw new HttpError('conflict', 409, 'the last admin cannot be deleted');
    if (u.status !== 'suspended') throw new HttpError('conflict', 409, 'suspend the account first, then delete it');
    await eraseAccount(id, actorId, ipPrefix, c);
  });
  await unlockUser(id);
}

/**
 * POST /api/admin/users/:id/reset-link (step-up on the route): a single-use 24 h link, audited.
 * @returns `{url}` to hand over out of band (no email in v1).
 */
export async function issueResetLink(actorId: string, id: string, ipPrefix: string): Promise<{ url: string }> {
  // v0.27: another admin resetting the owner's password would take the account over
  const [t] = await query<{ owner: boolean }>('select owner from users where id = $1', [id]);
  if (t?.owner) throw new HttpError('conflict', 409, "the owner's password can only be reset on the server: scripts/reset-password.ts");
  const token = await issueResetToken(id);
  notFoundUnless(token);
  await audit({ action: 'admin.reset_link', actorId, ipPrefix, target: id });
  return { url: resetUrl(token) };
}
