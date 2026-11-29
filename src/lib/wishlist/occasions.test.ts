import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as occasionsRoute from '@/app/api/occasions/route';
import * as occasionRoute from '@/app/api/occasions/[id]/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { jobs } from './jobs';
import { ITEM_REMOVED_JOB } from './items';
import { ITEM_UNSHARED_JOB } from './groups';
import { runOccasionLifecycle } from './occasions';
import { call, drainJobs, user } from './testkit';
import * as itemRoute from '@/app/api/items/[id]/route';

afterAll(() => pool.end());

describe('occasions', () => {
  it('CRUD is owner-only (404 for others) and validates dates', async () => {
    const a = await user();
    const b = await user();
    const { json: o } = await call(occasionsRoute.POST, a, { body: { name: 'Birthday', onDate: '2027-03-01', recurs: 'yearly' } });
    expect(o).toMatchObject({ name: 'Birthday', onDate: '2027-03-01', recurs: 'yearly' });
    expect((await call(occasionRoute.GET, b, { params: { id: o.id } })).status).toBe(404);
    expect((await call(occasionRoute.PATCH, b, { method: 'PATCH', params: { id: o.id }, body: { name: 'x' } })).status).toBe(404);
    expect((await call(occasionsRoute.POST, a, { body: { name: 'x', onDate: '2027-02-30' } })).status).toBe(400);
    expect((await call(occasionRoute.PATCH, a, { method: 'PATCH', params: { id: o.id }, body: { recurs: null } })).json.recurs).toBeNull();
    // Items can only use your own occasions.
    expect((await call(itemsRoute.POST, b, { body: { title: 't', occasionId: o.id } })).status).toBe(404);
  });

  it('A6: moves every item to past at on_date + 1 day in the owner tz, never reading grabs, and rolls yearly', async () => {
    const owner = await user();
    const fan = await user();
    await query(`update users set tz = 'America/Los_Angeles' where id = $1`, [owner.id]);
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(fan.id, g.id);
    const { json: o } = await call(occasionsRoute.POST, owner, { body: { name: 'Xmas', onDate: '2026-12-25', recurs: 'yearly' } });
    const grabbed = (await call(itemsRoute.POST, owner, { body: { title: 'A', occasionId: o.id, groupIds: [g.id] } })).json;
    const plain = (await call(itemsRoute.POST, owner, { body: { title: 'B', occasionId: o.id, groupIds: [g.id] } })).json;
    const noOccasion = (await call(itemsRoute.POST, owner, { body: { title: 'C', } })).json;
    await call(grabRoute.POST, fan, { params: { id: grabbed.id }, body: { intent: 'solo' } });

    // 2026-12-26T07:59Z is still 12-25 in Los Angeles.
    expect(await runOccasionLifecycle(new Date('2026-12-26T07:59:00Z'))).toBe(0);
    expect(await runOccasionLifecycle(new Date('2026-12-26T08:00:00Z'))).toBe(2);
    const rows = await query<{ id: string; status: string; past_at: Date | null }>('select id, status, past_at from items where id = any($1::uuid[])', [
      [grabbed.id, plain.id, noOccasion.id],
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[grabbed.id]!.status).toBe('past');
    expect(by[plain.id]!.status).toBe('past');
    expect(by[grabbed.id]!.past_at).toEqual(by[plain.id]!.past_at);
    expect(by[noOccasion.id]!.status).toBe('active');

    const notes = await query<{ payload: { itemIds: string[] } }>(`select payload from notifications where user_id = $1 and kind = 'occasion_past'`, [owner.id]);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.payload.itemIds.sort()).toEqual([grabbed.id, plain.id].sort());
    expect((await call(occasionRoute.GET, owner, { params: { id: o.id } })).json.onDate).toBe('2027-12-25');
    expect(await runOccasionLifecycle(new Date('2026-12-26T09:00:00Z'))).toBe(0);
  });

  it('catches up a yearly occasion several years late in one step', async () => {
    const owner = await user();
    const { json: o } = await call(occasionsRoute.POST, owner, { body: { name: 'Old', onDate: '2020-06-01', recurs: 'yearly' } });
    await runOccasionLifecycle(new Date('2026-11-28T12:00:00Z'));
    expect((await call(occasionRoute.GET, owner, { params: { id: o.id } })).json.onDate).toBe('2027-06-01');
  });
});

describe('grabber notification jobs (A3)', () => {
  it('item_removed reaches grabbers; item_unshared only those who lost visibility', async () => {
    const owner = await user();
    const [a, b] = [await user(), await user()];
    const { json: g1 } = await call(groupsRoute.POST, owner, { body: { name: 'G1' } });
    const { json: g2 } = await call(groupsRoute.POST, owner, { body: { name: 'G2' } });
    await joinGroup(a.id, g1.id);
    await joinGroup(b.id, g1.id);
    await joinGroup(b.id, g2.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Lamp', groupIds: [g1.id, g2.id] } });
    await call(grabRoute.POST, a, { params: { id: item.id }, body: { intent: 'start_group', targetCents: 9000 } });
    await call(grabRoute.POST, b, { params: { id: item.id }, body: { intent: 'join_group' } });

    await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { groupIds: [g2.id] } });
    await drainJobs(ITEM_UNSHARED_JOB, jobs[ITEM_UNSHARED_JOB]!);
    const unshared = await query<{ user_id: string }>(`select user_id from notifications where kind = 'item_unshared' and payload->>'itemId' = $1`, [item.id]);
    expect(unshared.map((n) => n.user_id)).toEqual([a.id]);

    await call(itemRoute.DELETE, owner, { method: 'DELETE', params: { id: item.id } });
    await drainJobs(ITEM_REMOVED_JOB, jobs[ITEM_REMOVED_JOB]!);
    const removed = await query<{ user_id: string }>(`select user_id from notifications where kind = 'item_removed' and payload->>'itemId' = $1`, [item.id]);
    expect(removed.map((n) => n.user_id).sort()).toEqual([a.id, b.id].sort());
    expect(await query(`select 1 from notifications where user_id = $1 and kind in ('item_removed', 'item_unshared')`, [owner.id])).toHaveLength(0);
  });
});
