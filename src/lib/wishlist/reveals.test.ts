import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as revealRoute from '@/app/api/items/[id]/reveal/route';
import * as revealsRoute from '@/app/api/reveals/route';
import * as answerRoute from '@/app/api/reveals/[id]/answer/route';
import * as withdrawRoute from '@/app/api/reveals/[id]/withdraw/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { jobs } from './jobs';
import { REVEAL_REQUESTED_JOB } from './reveals';
import { call, drainJobs, user, type TestUser } from './testkit';

afterAll(() => pool.end());

async function setup(nGrabbers: number) {
  const owner = await user('Owner');
  const fans: TestUser[] = [];
  for (let i = 0; i < nGrabbers + 1; i++) fans.push(await user(`Fan${i}`));
  const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
  for (const f of fans) await joinGroup(f.id, g.id);
  const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Bike', groupIds: [g.id] } });
  for (const [k, f] of fans.slice(0, nGrabbers).entries()) await call(grabRoute.POST, f, { params: { id: item.id }, body: k ? { intent: 'join_group' } : { intent: 'start_group', targetCents: 9000 } });
  return { owner, fans, item };
}

const ask = (owner: TestUser, id: string) => call(revealRoute.POST, owner, { params: { id } });
const answer = (u: TestUser, id: string, a: 'accepted' | 'declined') => call(answerRoute.POST, u, { params: { id }, body: { answer: a } });
const strip = (j: { requestId: string; createdAt: string }) => ({ ...j, requestId: 'x', createdAt: 'x' });

describe('A2: reveal requests', () => {
  it('the request response is identical for 0, 1 and N grabbers, and ≤1 per 30 days', async () => {
    const shapes = [];
    for (const n of [0, 1, 3]) {
      const { owner, item } = await setup(n);
      const r = await ask(owner, item.id);
      expect(r.status).toBe(201);
      shapes.push(strip(r.json));
      const again = await ask(owner, item.id);
      expect(again.status).toBe(429);
      expect(again.json.error.code).toBe('rate_limited');
    }
    expect(shapes[1]).toEqual(shapes[0]);
    expect(shapes[2]).toEqual(shapes[0]);
  });

  it('only the owner can ask; the notification goes to current grabbers via the worker', async () => {
    const { owner, fans, item } = await setup(2);
    expect((await ask(fans[2]!, item.id)).status).toBe(404);
    const { json: req } = await ask(owner, item.id);
    expect(await query(`select 1 from notifications where kind = 'reveal_requested' and payload->>'requestId' = $1`, [req.requestId])).toHaveLength(0);
    await drainJobs(REVEAL_REQUESTED_JOB, jobs[REVEAL_REQUESTED_JOB]!);
    const notified = await query<{ user_id: string }>(`select user_id from notifications where kind = 'reveal_requested' and payload->>'requestId' = $1`, [req.requestId]);
    expect(notified.map((n) => n.user_id).sort()).toEqual([fans[0]!.id, fans[1]!.id].sort());
  });

  it('declines stay invisible; accepts show the name snapshot; withdraw removes it', async () => {
    const { owner, fans, item } = await setup(3);
    const { json: req } = await ask(owner, item.id);
    const view = async () => (await call(revealRoute.GET, owner, { params: { id: item.id } })).json;
    const empty = await view();

    expect((await answer(fans[0]!, req.requestId, 'declined')).json.myAnswer).toBe('declined');
    expect(await view()).toEqual(empty);
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [owner.id])).toHaveLength(0);

    await answer(fans[1]!, req.requestId, 'accepted');
    await query(`update users set display_name = 'Renamed' where id = $1`, [fans[1]!.id]);
    expect((await view()).accepted).toEqual([{ displayName: 'Fan1' }]);
    const notes = await query<{ payload: object }>(`select payload from notifications where user_id = $1 and kind = 'reveal_answered'`, [owner.id]);
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes[0]!.payload)).not.toContain(fans[1]!.id);

    // Non-grabbers can't answer; the grabber list shows the request.
    expect((await answer(fans[3]!, req.requestId, 'accepted')).status).toBe(404);
    const mine = (await call(revealsRoute.GET, fans[2]!, { path: '/api/reveals?mine' })).json;
    expect(mine).toEqual([expect.objectContaining({ id: req.requestId, myAnswer: null, item: expect.objectContaining({ id: item.id }) })]);

    // Answer survives an un-grab; withdraw erases the name.
    await call(grabRoute.DELETE, fans[1]!, { method: 'DELETE', params: { id: item.id } });
    expect((await view()).accepted).toHaveLength(1);
    expect((await call(withdrawRoute.POST, fans[1]!, { params: { id: req.requestId } })).json.myAnswer).toBe('withdrawn');
    expect(await view()).toEqual(empty);
    // The owner's "someone revealed" notification goes with the last accept (A2).
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [owner.id])).toHaveLength(0);
    expect((await call(withdrawRoute.POST, fans[2]!, { params: { id: req.requestId } })).status).toBe(404);
  });

  it('the owner gets exactly one reveal_answered note per request, gone only when the last accept goes', async () => {
    const { owner, fans, item } = await setup(2);
    const { json: req } = await ask(owner, item.id);
    const notes = async () => (await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [owner.id])).length;
    await answer(fans[0]!, req.requestId, 'accepted');
    expect(await notes()).toBe(1);
    await answer(fans[1]!, req.requestId, 'accepted');
    expect(await notes()).toBe(1); // a second accept adds nothing
    await call(withdrawRoute.POST, fans[0]!, { params: { id: req.requestId } });
    expect(await notes()).toBe(1); // someone backing out is invisible
    await answer(fans[0]!, req.requestId, 'accepted');
    await answer(fans[0]!, req.requestId, 'declined');
    expect(await notes()).toBe(1);
    await answer(fans[1]!, req.requestId, 'declined');
    expect(await notes()).toBe(0);
  });
});
