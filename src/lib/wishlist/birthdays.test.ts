import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as birthdaysRoute from '@/app/api/birthdays/route';
import * as meRoute from '@/app/api/me/route';
import * as groupsRoute from '@/app/api/groups/route';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { joinGroup } from './groups';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());
beforeEach(() => __resetRateLimitsForTests());
const set = (u: TestUser, body: object) => call(meRoute.PATCH, u, { method: 'PATCH', body });
const seen = async (u: TestUser) => ((await call(birthdaysRoute.GET, u)).json as { userId: string; birthday: string; mine: boolean; groupId: string | null }[]);

describe('v0.30 birthdays', () => {
  it('validates MM-DD (Feb 29 yes, Feb 30 no) and clears', async () => {
    const u = await user();
    for (const bad of ['2-29', '02-30', '13-01', '00-10', '04-31', '1990-02-01', 'ab-cd', 5]) expect([bad, (await set(u, { birthday: bad })).status]).toEqual([bad, 400]);
    expect((await set(u, { birthday: '02-29', birthdayShared: true })).status).toBe(200);
    expect((await call(meRoute.GET, u)).json).toMatchObject({ birthday: '02-29', birthdayShared: true });
    expect((await set(u, { birthday: null })).json).toMatchObject({ birthday: null, birthdayShared: false });
    expect((await set(u, { displayName: 'Still me' })).json).toMatchObject({ birthday: null });
  });

  it('own always; fellow members only when shared; never strangers', async () => {
    const [me, friend, shy, stranger] = [await user('Me'), await user('Friend'), await user('Shy'), await user('Stranger')];
    const { json: g } = await call(groupsRoute.POST, me, { body: { name: 'Fam' } });
    await joinGroup(friend.id, g.id);
    await joinGroup(shy.id, g.id);
    await set(me, { birthday: '03-01', birthdayShared: false });
    await set(friend, { birthday: '07-04', birthdayShared: true });
    await set(shy, { birthday: '08-08', birthdayShared: false });
    await set(stranger, { birthday: '09-09', birthdayShared: true });
    const mine = await seen(me);
    expect(mine.map((b) => [b.userId, b.birthday, b.mine])).toEqual([[me.id, '03-01', true], [friend.id, '07-04', false]]);
    expect(mine.find((b) => b.userId === friend.id)!.groupId).toBe(g.id);
    // my unshared birthday stays mine
    expect((await seen(friend)).map((b) => b.userId)).toEqual([friend.id]);
    expect((await seen(stranger)).map((b) => b.userId)).toEqual([stranger.id]);
    // suspended accounts drop out
    await query("update users set status = 'suspended' where id = $1", [friend.id]);
    expect((await seen(me)).map((b) => b.userId)).toEqual([me.id]);
  });
});
