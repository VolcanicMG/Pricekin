import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as groupRoute from '@/app/api/groups/[id]/route';
import * as memberRoute from '@/app/api/groups/[id]/members/[userId]/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import { pool, query } from '@/lib/db';
import { joinGroup, leaveAllGroups } from './groups';
import { removeAllItemsForUser } from './items';
import { tx } from '@/lib/db';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());

async function group(admin: TestUser, ...members: TestUser[]): Promise<string> {
  const { json } = await call(groupsRoute.POST, admin, { body: { name: 'Fam' } });
  for (const m of members) await joinGroup(m.id, json.id);
  return json.id;
}

describe('groups', () => {
  it('creates a group with the creator as admin; non-members and junk ids get 404', async () => {
    const a = await user('Ann');
    const res = await call(groupsRoute.POST, a, { body: { name: 'Family' } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ name: 'Family', myRole: 'admin', memberCount: 1, members: [{ userId: a.id, displayName: 'Ann', role: 'admin' }] });
    const list = await call(groupsRoute.GET, a);
    expect(list.json.map((g: { id: string }) => g.id)).toContain(res.json.id);

    const stranger = await user();
    expect((await call(groupRoute.GET, stranger, { params: { id: res.json.id } })).status).toBe(404);
    expect((await call(groupRoute.GET, a, { params: { id: 'not-a-uuid' } })).status).toBe(404);
    expect((await call(groupsRoute.POST, a, { body: { name: 'x', extra: 1 } })).status).toBe(400);
  });

  it('a join posts "X joined" to every other member, once', async () => {
    const a = await user('Ann');
    const b = await user('Bob');
    const id = await group(a, b);
    const c = await user('Cy');
    expect(await joinGroup(c.id, id)).toEqual({ joined: true });
    expect(await joinGroup(c.id, id)).toEqual({ joined: false });
    const notes = await query<{ user_id: string; payload: { member: { displayName: string } } }>(
      `select user_id, payload from notifications where kind = 'member_joined' and payload->>'groupId' = $1 and payload->'member'->>'id' = $2`,
      [id, c.id],
    );
    expect(notes.map((n) => n.user_id).sort()).toEqual([a.id, b.id].sort());
    expect(notes[0]!.payload.member.displayName).toBe('Cy');
  });

  it('only admins rename or delete; members get 404', async () => {
    const a = await user();
    const b = await user();
    const id = await group(a, b);
    expect((await call(groupRoute.PATCH, b, { method: 'PATCH', params: { id }, body: { name: 'Mine' } })).status).toBe(404);
    expect((await call(groupRoute.PATCH, a, { method: 'PATCH', params: { id }, body: { name: 'Ours' } })).json.name).toBe('Ours');
    expect((await call(groupRoute.DELETE, b, { method: 'DELETE', params: { id } })).status).toBe(404);
    expect((await call(groupRoute.DELETE, a, { method: 'DELETE', params: { id } })).status).toBe(204);
    expect((await call(groupRoute.GET, a, { params: { id } })).status).toBe(404);
  });

  it('leaving unshares your items from that group, queues the grabber job, and promotes a new admin', async () => {
    const a = await user();
    const b = await user();
    const id = await group(a, b);
    const item = (await call(itemsRoute.POST, a, { body: { title: 'Kite', groupIds: [id] } })).json;
    const res = await call(memberRoute.DELETE, a, { method: 'DELETE', params: { id, userId: 'me' } });
    expect(res.status).toBe(204);
    expect(await query('select 1 from item_groups where item_id = $1', [item.id])).toHaveLength(0);
    const [job] = await query<{ payload: { itemIds: string[] } }>(
      `select payload from jobs where kind = 'wishlist.item_unshared' and payload->'itemIds' ? $1`,
      [item.id],
    );
    expect(job).toBeDefined();
    const detail = (await call(groupRoute.GET, b, { params: { id } })).json;
    expect(detail.members).toEqual([expect.objectContaining({ userId: b.id, role: 'admin' })]);
    // The last member out deletes the group.
    await call(memberRoute.DELETE, b, { method: 'DELETE', params: { id, userId: 'me' } });
    expect(await query('select 1 from groups where id = $1', [id])).toHaveLength(0);
  });

  it('admins remove members and change roles; the last admin cannot be demoted', async () => {
    const a = await user();
    const b = await user();
    const c = await user();
    const id = await group(a, b, c);
    expect((await call(memberRoute.DELETE, b, { method: 'DELETE', params: { id, userId: c.id } })).status).toBe(404);
    expect((await call(memberRoute.DELETE, a, { method: 'DELETE', params: { id, userId: c.id } })).status).toBe(204);
    const demote = await call(memberRoute.PATCH, a, { method: 'PATCH', params: { id, userId: 'me' }, body: { role: 'member' } });
    expect(demote.status).toBe(409);
    const promote = await call(memberRoute.PATCH, a, { method: 'PATCH', params: { id, userId: b.id }, body: { role: 'admin' } });
    expect(promote.json.members.find((m: { userId: string }) => m.userId === b.id).role).toBe('admin');
  });

  it('account deletion helpers remove every item and membership in the caller\'s tx; grabs persist', async () => {
    const a = await user();
    const b = await user();
    const id = await group(a, b);
    const item = (await call(itemsRoute.POST, a, { body: { title: 'Kite', groupIds: [id] } })).json;
    await call(grabRoute.POST, b, { params: { id: item.id }, body: { intent: 'solo' } });
    await tx(async (c) => {
      await removeAllItemsForUser(a.id, c);
      await leaveAllGroups(a.id, c);
    });
    expect((await query<{ status: string }>('select status from items where id = $1', [item.id]))[0]!.status).toBe('removed');
    expect(await query('select 1 from group_members where user_id = $1', [a.id])).toHaveLength(0);
    expect(await query('select 1 from grabs where item_id = $1', [item.id])).toHaveLength(1);
    expect(await query(`select 1 from jobs where kind = 'wishlist.item_removed' and payload->'itemIds' ? $1`, [item.id])).toHaveLength(1);
  });
});
