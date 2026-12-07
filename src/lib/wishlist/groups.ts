import 'server-only';
import { pool, query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { enqueueItemJob, notifyMany } from '@/lib/notify/notify';
import type { Group, GroupDetail, Member, Role } from '@/lib/types';
import { notFound } from './common';
import { revokeInvitesBy } from './seams';

/** Job: tell grabbers of these items that they can no longer see them (A3, sent by the worker). */
export const ITEM_UNSHARED_JOB = 'wishlist.item_unshared';

type GroupRow = { id: string; name: string; my_role: Role; member_count: number; created_at: Date };

const toGroup = (r: GroupRow): Group => ({ id: r.id, name: r.name, myRole: r.my_role, memberCount: r.member_count, createdAt: r.created_at.toISOString() });

const GROUP_SELECT = `
  select g.id, g.name, m.role as my_role, g.created_at,
         (select count(*)::int from group_members x where x.group_id = g.id) as member_count
    from group_members m join groups g on g.id = m.group_id`;

/** Groups the user belongs to, oldest first. */
export async function listGroups(userId: string): Promise<Group[]> {
  return (await query<GroupRow>(`${GROUP_SELECT} where m.user_id = $1 order by g.created_at, g.id`, [userId])).map(toGroup);
}

/** A group with its member list (join dates always visible). 404 unless the user is a member. */
export async function getGroup(userId: string, groupId: string, db: Db = pool): Promise<GroupDetail> {
  const [g] = await query<GroupRow>(`${GROUP_SELECT} where m.user_id = $1 and g.id = $2`, [userId, groupId], db);
  if (!g) throw notFound();
  const members = await query<{ user_id: string; display_name: string; role: Role; joined_at: Date }>(
    `select gm.user_id, u.display_name, gm.role, gm.joined_at
       from group_members gm join users u on u.id = gm.user_id
      where gm.group_id = $1 order by gm.joined_at, gm.user_id`,
    [groupId],
    db,
  );
  return {
    ...toGroup(g),
    members: members.map((m): Member => ({ userId: m.user_id, displayName: m.display_name, role: m.role, joinedAt: m.joined_at.toISOString() })),
  };
}

/** Creates a group with the creator as its first admin. */
export async function createGroup(userId: string, name: string): Promise<GroupDetail> {
  return tx(async (c) => {
    const [g] = await query<{ id: string }>('insert into groups (name, created_by) values ($1, $2) returning id', [name, userId], c);
    await query(`insert into group_members (group_id, user_id, role) values ($1, $2, 'admin')`, [g!.id, userId], c);
    return getGroup(userId, g!.id, c);
  });
}

/** Which group invitations `dropInvitations` deletes. */
export type InvitationSelector = { id: string } | { groupId: string; invitedBy?: string } | { invitedBy: string } | { userOrInviter: string };

/**
 * v0.28: deletes the selected group invitations and their `group_invited` notifications. Every invitation delete
 * goes through here (answer, cancel, leave/remove/demote, suspension, group and account deletion).
 */
export async function dropInvitations(sel: InvitationSelector, c: Db): Promise<void> {
  const [where, params] =
    'id' in sel ? ['id = $1', [sel.id]]
    : 'userOrInviter' in sel ? ['user_id = $1 or invited_by = $1', [sel.userOrInviter]]
    : 'groupId' in sel ? (sel.invitedBy ? ['group_id = $1 and invited_by = $2', [sel.groupId, sel.invitedBy]] : ['group_id = $1', [sel.groupId]])
    : ['invited_by = $1', [sel.invitedBy]];
  const gone = await query<{ id: string }>(`delete from group_invitations where ${where} returning id`, params, c);
  if (gone.length) await query("delete from notifications where kind = 'group_invited' and payload->>'invitationId' = any($1::text[])", [gone.map((r) => r.id)], c);
}

/** Throws 404 unless `userId` is an admin of the group (non-members and members alike, H9). */
async function requireAdmin(userId: string, groupId: string, db: Db): Promise<void> {
  const [row] = await query(`select 1 from group_members where group_id = $1 and user_id = $2 and role = 'admin'`, [groupId, userId], db);
  if (!row) throw notFound();
}

/** Renames a group (group admins only). */
export async function renameGroup(userId: string, groupId: string, name: string): Promise<GroupDetail> {
  return tx(async (c) => {
    await requireAdmin(userId, groupId, c);
    await query('update groups set name = $2 where id = $1', [groupId, name], c);
    return getGroup(userId, groupId, c);
  });
}

/**
 * Deletes a group (group admins only). Items shared to it lose that share; their grabbers are told
 * by the worker (A3: the job is queued in this transaction, which never reads grabs).
 */
export async function deleteGroup(userId: string, groupId: string): Promise<void> {
  await tx(async (c) => {
    await requireAdmin(userId, groupId, c);
    const items = await query<{ item_id: string }>('select item_id from item_groups where group_id = $1', [groupId], c);
    await dropInvitations({ groupId }, c);
    await query('delete from groups where id = $1', [groupId], c);
    await enqueueItemJob(c, ITEM_UNSHARED_JOB, items.map((r) => r.item_id));
  });
}

/**
 * Adds a user to a group (platform calls this from invite redeem and admin approval). Idempotent.
 * A new join posts "X joined" to every other member, in the same transaction.
 * @param db The caller's transaction client, so the join commits with the invite use.
 * @returns Whether a membership row was created.
 */
export async function joinGroup(userId: string, groupId: string, db: Db = pool): Promise<{ joined: boolean }> {
  const [row] = await query<{ group_name: string; display_name: string }>(
    `with ins as (
       insert into group_members (group_id, user_id) values ($1, $2) on conflict do nothing returning group_id
     )
     select g.name as group_name, u.display_name
       from ins join groups g on g.id = ins.group_id join users u on u.id = $2`,
    [groupId, userId],
    db,
  );
  if (!row) return { joined: false };
  const others = await query<{ user_id: string }>('select user_id from group_members where group_id = $1 and user_id <> $2', [groupId, userId], db);
  await notifyMany(
    db,
    others.map((o) => o.user_id),
    'member_joined',
    { groupId, groupName: row.group_name, member: { id: userId, displayName: row.display_name } },
  );
  return { joined: true };
}

/**
 * Removes `targetId` from a group: they leave (`actorId === targetId`) or a group admin removes them.
 * Always succeeds the same way (A3). Their items lose this group's share (grabbers told via a job),
 * invites they minted for it are revoked, and existing grabs persist. The last member out deletes
 * the group; if no admin remains, the longest-standing member is promoted.
 */
export async function removeMember(actorId: string, groupId: string, targetId: string, db?: Db): Promise<void> {
  const run = async (c: Db) => {
    const [actor] = await query<{ role: Role }>('select role from group_members where group_id = $1 and user_id = $2', [groupId, actorId], c);
    if (!actor || (actorId !== targetId && actor.role !== 'admin')) throw notFound();
    const [gone] = await query('delete from group_members where group_id = $1 and user_id = $2 returning user_id', [groupId, targetId], c);
    if (!gone) throw notFound();
    const unshared = await query<{ item_id: string }>(
      `delete from item_groups ig using items i
        where ig.item_id = i.id and i.owner_id = $1 and ig.group_id = $2 returning ig.item_id`,
      [targetId, groupId],
      c,
    );
    await enqueueItemJob(c, ITEM_UNSHARED_JOB, unshared.map((r) => r.item_id));
    await revokeInvitesBy({ createdBy: targetId, groupId }, c);
    await dropInvitations({ groupId, invitedBy: targetId }, c);
    const [left] = await query<{ n: number; admins: number }>(
      `select count(*)::int as n, count(*) filter (where role = 'admin')::int as admins from group_members where group_id = $1`,
      [groupId],
      c,
    );
    if (!left!.n) {
      await dropInvitations({ groupId }, c);
      await query('delete from groups where id = $1', [groupId], c);
    } else if (!left!.admins) {
      await query(
        `update group_members set role = 'admin'
          where (group_id, user_id) = (select group_id, user_id from group_members where group_id = $1 order by joined_at, user_id limit 1)`,
        [groupId],
        c,
      );
    }
  };
  if (db) await run(db);
  else await tx(run);
}

/** Changes a member's role (group admins only). Demoting the last admin is a 409; a demoted admin's pending invitations go. */
export async function setMemberRole(actorId: string, groupId: string, targetId: string, role: Role): Promise<GroupDetail> {
  return tx(async (c) => {
    await requireAdmin(actorId, groupId, c);
    const [row] = await query('update group_members set role = $3 where group_id = $1 and user_id = $2 returning 1', [groupId, targetId, role], c);
    if (!row) throw notFound();
    const [{ admins } = { admins: 0 }] = await query<{ admins: number }>(
      `select count(*)::int as admins from group_members where group_id = $1 and role = 'admin'`,
      [groupId],
      c,
    );
    if (!admins) throw new HttpError('conflict', 409, 'a group needs at least one admin');
    if (role !== 'admin') await dropInvitations({ groupId, invitedBy: targetId }, c);
    return getGroup(actorId, groupId, c);
  });
}

/** Account deletion (v0.3): leaves every group through the normal leave path (and drops v0.28 invitations), in the caller's transaction. */
export async function leaveAllGroups(userId: string, db: Db): Promise<void> {
  // v0.28: pending invitations to or from them go too
  await dropInvitations({ userOrInviter: userId }, db);
  const groups = await query<{ group_id: string }>('select group_id from group_members where user_id = $1 order by group_id', [userId], db);
  for (const g of groups) await removeMember(userId, g.group_id, userId, db);
}

/** 404 unless `userId` administers the group; used before minting a group invite. */
export async function assertGroupAdmin(userId: string, groupId: string): Promise<void> {
  await requireAdmin(userId, groupId, pool);
}
