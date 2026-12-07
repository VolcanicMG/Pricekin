import 'server-only';
import { audit } from '@/lib/audit/audit';
import { pool, query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { notify } from '@/lib/notify/notify';
import type { GroupInvitation, InvitableUser, InviteUserResult, MyGroupInvitation } from '@/lib/types';
import { notFound } from './common';
import { dropInvitations, joinGroup } from './groups';

// v0.28: a group admin invites an existing account; it becomes a member only when the invitee accepts.

/** 404 unless `userId` administers the group (H9). */
async function requireAdmin(userId: string, groupId: string, db: Db): Promise<void> {
  const [row] = await query(`select 1 from group_members where group_id = $1 and user_id = $2 and role = 'admin'`, [groupId, userId], db);
  if (!row) throw notFound();
}

/** GET /api/groups/:id/invitations: every pending invite by its typed email (group admins only); `user_id` never leaks. */
export async function listGroupInvitations(actorId: string, groupId: string): Promise<GroupInvitation[]> {
  await requireAdmin(actorId, groupId, pool);
  const rows = await query<{ id: string; email: string; by_id: string; by_name: string; created_at: Date }>(
    `select i.id, i.email::text as email, i.invited_by as by_id, b.display_name as by_name, i.created_at
       from group_invitations i join users b on b.id = i.invited_by
      where i.group_id = $1 order by i.created_at, i.id`,
    [groupId],
  );
  return rows.map((r) => ({ id: r.id, email: r.email, invitedBy: { id: r.by_id, displayName: r.by_name }, createdAt: r.created_at.toISOString() }));
}

/**
 * GET /api/groups/:id/invitable: instance admins (who already see every account) get a picker of active users who
 * aren't members or invited; anyone else 404, so the user list never reaches members.
 */
export async function invitableUsers(actorId: string, actorRole: 'admin' | 'member', groupId: string): Promise<InvitableUser[]> {
  if (actorRole !== 'admin') throw notFound();
  await requireAdmin(actorId, groupId, pool);
  const rows = await query<{ id: string; display_name: string; email: string }>(
    `select u.id, u.display_name, u.email from users u
      where u.status = 'active'
        and not exists (select 1 from group_members m where m.group_id = $1 and m.user_id = u.id)
        and not exists (select 1 from group_invitations i where i.group_id = $1 and i.email = u.email)
      order by u.display_name, u.id limit 500`,
    [groupId],
  );
  return rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email }));
}

/**
 * POST /api/groups/:id/invitations `{ email }` (anyone who administers the group) or `{ userId }` (instance admins).
 * No enumeration: every valid call stores a row under the email (first invite wins) and answers `sent`, and the
 * pending list shows only emails. `user_id` is set, and the invitee notified, only for an active account that isn't
 * already a member; unknown, pending, suspended, deleted and member emails get an inert row. Audits
 * `invite.group_user` (`invitee` null unless someone was notified), in one transaction.
 */
export async function inviteUser(
  actor: { userId: string; role: 'admin' | 'member' },
  groupId: string,
  b: { email?: string; userId?: string },
  ipPrefix: string,
): Promise<InviteUserResult> {
  if ((b.email === undefined) === (b.userId === undefined)) throw new HttpError('bad_request', 400, 'send exactly one of email or userId');
  if (b.userId !== undefined && actor.role !== 'admin') throw new HttpError('bad_request', 400, 'userId: only instance admins pick from the user list');
  return tx(async (c) => {
    await requireAdmin(actor.userId, groupId, c);
    let email = b.email;
    if (b.userId !== undefined) {
      const [p] = await query<{ email: string }>("select email::text as email from users where id = $1 and status = 'active'", [b.userId], c);
      if (!p) throw new HttpError('bad_request', 400, 'userId: not an active account');
      email = p.email;
    }
    const [u] = await query<{ id: string }>(
      `select u.id from users u
        where u.email = $1 and u.status = 'active'
          and not exists (select 1 from group_members m where m.group_id = $2 and m.user_id = u.id)`,
      [email, groupId],
      c,
    );
    const [ins] = await query<{ id: string }>(
      `insert into group_invitations (group_id, email, user_id, invited_by) values ($1, $2, $3, $4)
       on conflict (group_id, email) do nothing returning id`,
      [groupId, email, u?.id ?? null, actor.userId],
      c,
    );
    const notified = ins && u ? u.id : null;
    if (notified) {
      const [by] = await query<{ display_name: string }>('select display_name from users where id = $1', [actor.userId], c);
      const [g] = await query<{ name: string }>('select name from groups where id = $1', [groupId], c);
      await notify(notified, 'group_invited', { invitationId: ins!.id, groupId, groupName: g!.name, invitedBy: { id: actor.userId, displayName: by!.display_name } }, c);
    }
    await audit({ action: 'invite.group_user', actorId: actor.userId, ipPrefix, target: groupId, meta: { invitee: notified, via: b.email !== undefined ? 'email' : 'picker' } }, c);
    return { status: 'sent' } as const;
  });
}

/** Deletes an invitation and its notification (accept, decline, cancel). */
const resolve = (id: string, c: Db) => dropInvitations({ id }, c);

/** DELETE /api/groups/:id/invitations/:invitationId: a group admin cancels a pending invitation. */
export async function cancelInvitation(actorId: string, groupId: string, id: string): Promise<void> {
  await tx(async (c) => {
    await requireAdmin(actorId, groupId, c);
    const [r] = await query('select 1 from group_invitations where id = $1 and group_id = $2 for update', [id, groupId], c);
    if (!r) throw notFound();
    await resolve(id, c);
  });
}

/** GET /api/group-invitations: invitations waiting for the caller, oldest first. */
export async function myInvitations(userId: string): Promise<MyGroupInvitation[]> {
  const rows = await query<{ id: string; group_id: string; group_name: string; by_id: string; by_name: string; created_at: Date }>(
    `select i.id, i.group_id, g.name as group_name, i.invited_by as by_id, b.display_name as by_name, i.created_at
       from group_invitations i join groups g on g.id = i.group_id join users b on b.id = i.invited_by
      where i.user_id = $1 order by i.created_at, i.id`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, group: { id: r.group_id, name: r.group_name }, invitedBy: { id: r.by_id, displayName: r.by_name }, createdAt: r.created_at.toISOString() }));
}

/**
 * POST /api/group-invitations/:id/accept|decline: only the invitee (anyone else 404). Accepting joins the group
 * through `joinGroup` (members get "X joined").
 * @returns The group id when accepted.
 */
export async function answerInvitation(userId: string, id: string, accept: boolean): Promise<{ groupId: string | null }> {
  return tx(async (c) => {
    const [r] = await query<{ group_id: string }>('select group_id from group_invitations where id = $1 and user_id = $2 for update', [id, userId], c);
    if (!r) throw notFound();
    await resolve(id, c);
    if (!accept) return { groupId: null };
    await joinGroup(userId, r.group_id, c);
    return { groupId: r.group_id };
  });
}
