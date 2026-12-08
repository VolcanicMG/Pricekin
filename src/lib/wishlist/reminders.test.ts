import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as occasionsRoute from '@/app/api/occasions/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { runOccasionReminders } from './reminders';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());

// Dates far from every other test file's occasions, so their notifications are never touched.
const DAY = '2031-03-15';
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

const notes = (u: TestUser, kind: string) =>
  query<{ payload: Record<string, unknown> }>('select payload from notifications where user_id = $1 and kind = $2 order by created_at, id', [u.id, kind]);

async function family(onDate = DAY) {
  const owner = await user('Owner');
  const fan = await user('Fan');
  const other = await user('Other');
  const outsider = await user('Outsider');
  const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
  await joinGroup(fan.id, g.id);
  await joinGroup(other.id, g.id);
  const { json: o } = await call(occasionsRoute.POST, owner, { body: { name: 'Birthday', onDate } });
  const a = (await call(itemsRoute.POST, owner, { body: { title: 'A', occasionId: o.id, groupIds: [g.id] } })).json;
  await call(itemsRoute.POST, owner, { body: { title: 'B', occasionId: o.id, groupIds: [g.id] } });
  await call(itemsRoute.POST, owner, { body: { title: 'Private', occasionId: o.id } });
  return { owner, fan, other, outsider, o, a };
}

describe('occasion reminders (v0.31)', () => {
  it('14 and 5 days out: owner gets a nudge with no grab info, givers get what they can still get, once each', async () => {
    const { owner, fan, other, outsider, o, a } = await family();
    await call(grabRoute.POST, other, { params: { id: a.id }, body: { intent: 'solo' } });

    await runOccasionReminders(at('2031-02-28')); // 15 days
    expect(await notes(owner, 'occasion_soon')).toHaveLength(0);

    await runOccasionReminders(at('2031-03-01')); // 14 days
    await runOccasionReminders(at('2031-03-01'));
    await runOccasionReminders(at('2031-03-02'));
    expect((await notes(owner, 'occasion_soon')).map((n) => n.payload)).toEqual([{ occasionId: o.id, name: 'Birthday', onDate: DAY, days: 14 }]);
    expect((await notes(fan, 'gift_reminder')).map((n) => n.payload)).toEqual([
      { owner: { id: owner.id, displayName: 'Owner' }, name: 'Birthday', onDate: DAY, days: 14, available: 1 },
    ]);
    // `other` reserved A, so B is still open to them too
    expect((await notes(other, 'gift_reminder')).map((n) => n.payload.available)).toEqual([1]);
    expect(await notes(outsider, 'gift_reminder')).toHaveLength(0);
    expect(await notes(owner, 'gift_reminder')).toHaveLength(0);

    await runOccasionReminders(at('2031-03-10')); // 5 days
    expect((await notes(owner, 'occasion_soon')).map((n) => n.payload.days)).toEqual([14, 5]);
    expect((await notes(fan, 'gift_reminder')).map((n) => n.payload.days)).toEqual([14, 5]);
  });

  it('A1: the owner nudge is identical with 0 or N grabs', async () => {
    const x = await family('2031-04-15');
    const y = await family('2031-04-15');
    await call(grabRoute.POST, y.fan, { params: { id: y.a.id }, body: { intent: 'solo' } });
    await runOccasionReminders(at('2031-04-01'));
    const strip = (rows: { payload: Record<string, unknown> }[]) => rows.map(({ payload }) => ({ ...payload, occasionId: null }));
    expect(await notes(x.owner, 'occasion_soon')).toHaveLength(1);
    expect(strip(await notes(y.owner, 'occasion_soon'))).toEqual(strip(await notes(x.owner, 'occasion_soon')));
  });

  it('an occasion set inside the 5-day window gets only the 5-day reminder, never a late 14-day one', async () => {
    const { owner } = await family('2031-05-15');
    await runOccasionReminders(at('2031-05-12'));
    await runOccasionReminders(at('2031-05-13'));
    expect((await notes(owner, 'occasion_soon')).map((n) => n.payload.days)).toEqual([3]);
  });

  it('set 7 days out: no 14-day reminder the day before the 5-day one; nothing on the day itself', async () => {
    const { owner } = await family('2031-07-15');
    for (const d of ['2031-07-08', '2031-07-09', '2031-07-10', '2031-07-15']) await runOccasionReminders(at(d));
    expect((await notes(owner, 'occasion_soon')).map((n) => n.payload.days)).toEqual([5]);
    const { owner: late } = await family('2031-08-15');
    await runOccasionReminders(at('2031-08-15'));
    expect(await notes(late, 'occasion_soon')).toHaveLength(0);
  });

  it('no reminder for a giver with nothing left to get, or a suspended one', async () => {
    const { fan, other, a } = await family('2031-06-15');
    const b = (await query<{ id: string }>(`select id from items where title = 'B' and occasion_id = (select occasion_id from items where id = $1)`, [a.id]))[0]!;
    await call(grabRoute.POST, other, { params: { id: a.id }, body: { intent: 'solo' } });
    await call(grabRoute.POST, other, { params: { id: b.id }, body: { intent: 'solo' } });
    await query(`update users set status = 'suspended' where id = $1`, [fan.id]);
    await runOccasionReminders(at('2031-06-10'));
    expect(await notes(fan, 'gift_reminder')).toHaveLength(0);
    expect(await notes(other, 'gift_reminder')).toHaveLength(0);
  });
});
