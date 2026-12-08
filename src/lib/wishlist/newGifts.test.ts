import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as newRoute from '@/app/api/groups/new/route';
import * as seenRoute from '@/app/api/groups/[id]/seen/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { ITEM_ADDED_JOB } from './items';
import { jobs } from './jobs';
import { call, drainJobs, user, type TestUser } from './testkit';

afterAll(() => pool.end());

const added = (u: TestUser) =>
  query<{ payload: Record<string, unknown> }>(`select payload from notifications where user_id = $1 and kind = 'item_added' order by created_at, id`, [u.id]);
const drain = () => drainJobs(ITEM_ADDED_JOB, jobs[ITEM_ADDED_JOB]!);
const groupItems = async (u: TestUser, gid: string) =>
  (await call(itemsRoute.GET, u, { path: `/api/items?group=${gid}` })).json as { id: string; isNew?: boolean }[];

async function setup() {
  const [owner, fan, quiet, outsider] = [await user('Ana'), await user('Fan'), await user('Quiet'), await user('Out')];
  const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Family' } });
  const { json: g2 } = await call(groupsRoute.POST, owner, { body: { name: 'Cousins' } });
  await joinGroup(fan.id, g.id);
  await joinGroup(fan.id, g2.id);
  await joinGroup(quiet.id, g.id);
  await query(`update users set status = 'suspended' where id = $1`, [quiet.id]);
  return { owner, fan, quiet, outsider, g, g2 };
}

describe('v0.32 new gifts', () => {
  it('sharing a gift notifies fellow members at once: once each, never the owner, suspended or outsiders', async () => {
    const { owner, fan, quiet, outsider, g, g2 } = await setup();
    const { json: it1 } = await call(itemsRoute.POST, owner, { body: { title: 'Wool scarf', groupIds: [g.id, g2.id] } });
    expect(await drain()).toBeGreaterThanOrEqual(1);
    expect((await added(fan)).map((n) => n.payload)).toEqual([
      { itemId: it1.id, title: 'Wool scarf', owner: { id: owner.id, displayName: 'Ana' }, groupId: g2.id, groupName: 'Cousins' },
    ]);
    for (const u of [owner, quiet, outsider]) expect(await added(u)).toHaveLength(0);

    // a private draft never notifies; sharing it later does; re-saving the same groups doesn't
    const { json: draft } = await call(itemsRoute.POST, owner, { body: { title: 'Draft' } });
    await drain();
    expect(await added(fan)).toHaveLength(1);
    await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: draft.id }, body: { groupIds: [g.id] } });
    await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: draft.id }, body: { groupIds: [g.id] } });
    await drain();
    expect((await added(fan)).map((n) => n.payload.title)).toEqual(['Wool scarf', 'Draft']);
  });

  it('a gift removed before the job runs notifies no one', async () => {
    const { owner, fan, g } = await setup();
    const { json: it1 } = await call(itemsRoute.POST, owner, { body: { title: 'Gone', groupIds: [g.id] } });
    await query(`update items set status = 'removed' where id = $1`, [it1.id]);
    await drain();
    expect(await added(fan)).toHaveLength(0);
  });

  it('NEW until the member opens the group; counts per group, each gift once in the total, never your own', async () => {
    const { owner, fan, g, g2 } = await setup();
    const { json: a } = await call(itemsRoute.POST, owner, { body: { title: 'A', groupIds: [g.id, g2.id] } });
    const { json: b } = await call(itemsRoute.POST, owner, { body: { title: 'B', groupIds: [g.id] } });
    await call(itemsRoute.POST, fan, { body: { title: 'Mine', groupIds: [g.id] } });

    expect((await call(newRoute.GET, fan)).json).toEqual({ total: 2, byGroup: { [g.id]: 2, [g2.id]: 1 } });
    expect(Object.fromEntries((await groupItems(fan, g.id)).map((i) => [i.id, i.isNew]))).toEqual({ [a.id]: true, [b.id]: true });

    expect((await call(seenRoute.POST, fan, { method: 'POST', params: { id: g.id } })).status).toBe(204);
    expect((await groupItems(fan, g.id)).every((i) => i.isNew === false)).toBe(true);
    // A is still new in Cousins, which they haven't opened
    expect((await call(newRoute.GET, fan)).json).toEqual({ total: 1, byGroup: { [g2.id]: 1 } });
    expect((await groupItems(fan, g2.id)).map((i) => i.isNew)).toEqual([true]);
    // the owner's own gifts never count for them
    expect((await call(newRoute.GET, owner)).json.byGroup[g.id]).toBe(1);
  });

  it('seen is member-only (404 otherwise)', async () => {
    const { outsider, g } = await setup();
    expect((await call(seenRoute.POST, outsider, { method: 'POST', params: { id: g.id } })).status).toBe(404);
  });
});
