import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as revealRoute from '@/app/api/items/[id]/reveal/route';
import * as notificationsRoute from '@/app/api/notifications/route';
import * as revealsRoute from '@/app/api/reveals/route';
import * as answerRoute from '@/app/api/reveals/[id]/answer/route';
import * as withdrawRoute from '@/app/api/reveals/[id]/withdraw/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());

/** Owner + a solo grabber + an asker (+ an outsider), with one item the grabber reserved. */
async function setup() {
  const owner = await user('Owner');
  const grabber = await user('Grabber');
  const asker = await user('Asker');
  const other = await user('Other');
  const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
  for (const u of [grabber, asker, other]) await joinGroup(u.id, g.id);
  const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Bike', groupIds: [g.id] } });
  await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } });
  return { owner, grabber, asker, other, item };
}

const ask = (u: TestUser, id: string) => call(revealRoute.POST, u, { params: { id } });
const answer = (u: TestUser, id: string, a: 'accepted' | 'declined') => call(answerRoute.POST, u, { params: { id }, body: { answer: a } });
const asked = async (u: TestUser) => (await call(revealsRoute.GET, u, { path: '/api/reveals?asked' })).json;
const incoming = async (u: TestUser) => (await call(revealsRoute.GET, u, { path: '/api/reveals?mine' })).json;

describe('v0.16 A2: members ask a solo grabber; the owner never can', () => {
  it('the owner gets 404 on every ask path, before and after a member asks', async () => {
    const { owner, asker, item } = await setup();
    expect((await ask(owner, item.id)).status).toBe(404);
    const { json: r } = await ask(asker, item.id);
    expect((await answer(owner, r.requestId, 'accepted')).status).toBe(404);
    expect((await call(withdrawRoute.POST, owner, { params: { id: r.requestId } })).status).toBe(404);
    expect(await asked(owner)).toEqual([]);
    expect(await incoming(owner)).toEqual([]);
  });

  it('a member asks; the grabber is notified and accepts; only the asker sees the name', async () => {
    const { owner, grabber, asker, other, item } = await setup();
    const ownerBefore = [(await call(itemRoute.GET, owner, { params: { id: item.id } })).text, (await call(notificationsRoute.GET, owner)).text];
    const r = await ask(asker, item.id);
    expect(r.status).toBe(201);
    expect(r.json).toEqual({ requestId: expect.any(String), itemId: item.id, createdAt: expect.any(String), revealed: null });
    const [note] = await query<{ payload: { asker: { displayName: string } } }>(`select payload from notifications where user_id = $1 and kind = 'reveal_requested'`, [grabber.id]);
    expect(note!.payload.asker.displayName).toBe('Asker');
    expect(await incoming(grabber)).toEqual([expect.objectContaining({ id: r.json.requestId, asker: { id: asker.id, displayName: 'Asker' }, myAnswer: null })]);

    expect((await answer(grabber, r.json.requestId, 'accepted')).json.myAnswer).toBe('accepted');
    expect((await asked(asker))[0].revealed).toEqual({ displayName: 'Grabber' });
    expect(await asked(other)).toEqual([]);
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [asker.id])).toHaveLength(1);
    // The owner's view is byte-identical throughout.
    expect([(await call(itemRoute.GET, owner, { params: { id: item.id } })).text, (await call(notificationsRoute.GET, owner)).text]).toEqual(ownerBefore);

    // Withdraw removes the name and the asker's note.
    await call(withdrawRoute.POST, grabber, { params: { id: r.json.requestId } });
    expect((await asked(asker))[0].revealed).toBeNull();
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [asker.id])).toHaveLength(0);
  });

  it('a decline reads like no answer, and the asker can’t re-ask for 30 days', async () => {
    const { grabber, asker, item } = await setup();
    const { json: r } = await ask(asker, item.id);
    const pending = await asked(asker);
    const again = await ask(asker, item.id);
    expect(again.status).toBe(429); // one open ask per asker per item
    await answer(grabber, r.requestId, 'declined');
    expect(await asked(asker)).toEqual(pending);
    const afterDecline = await ask(asker, item.id);
    expect([afterDecline.status, afterDecline.text]).toEqual([again.status, again.text]); // can't tell a decline from pending
    // Past the window the asker may ask again.
    await query(`update reveal_requests set created_at = now() - interval '31 days' where id = $1`, [r.requestId]);
    expect((await ask(asker, item.id)).status).toBe(201);
  });

  it('only reserved solo items, never your own grab, never to outsiders', async () => {
    const { owner, grabber, asker, item } = await setup();
    const outsider = await user('Out');
    expect((await ask(outsider, item.id)).status).toBe(404);
    expect((await ask(grabber, item.id)).status).toBe(409);
    const { json: free } = await call(itemsRoute.POST, owner, { body: { title: 'Free', groupIds: (await call(itemRoute.GET, owner, { params: { id: item.id } })).json.groupIds } });
    expect((await ask(asker, free.id)).status).toBe(409);
    await call(grabRoute.POST, grabber, { params: { id: free.id }, body: { intent: 'start_group', targetCents: 5000 } });
    expect((await ask(asker, free.id)).status).toBe(409); // group gifts: contributors already see each other
  });

  it('a non-grabber can’t answer; an ex-grabber can’t answer a pending ask', async () => {
    const { grabber, asker, other, item } = await setup();
    const { json: r } = await ask(asker, item.id);
    expect((await answer(other, r.requestId, 'accepted')).status).toBe(404);
    await call(grabRoute.DELETE, grabber, { method: 'DELETE', params: { id: item.id } });
    expect((await answer(grabber, r.requestId, 'accepted')).status).toBe(404);
  });

  it('the asker is named to the grabber only if they share a group', async () => {
    const owner = await user('Owner');
    const grabber = await user('Grabber');
    const asker = await user('Asker');
    const { json: g1 } = await call(groupsRoute.POST, owner, { body: { name: 'G1' } });
    const { json: g2 } = await call(groupsRoute.POST, owner, { body: { name: 'G2' } });
    await joinGroup(asker.id, g1.id);
    await joinGroup(grabber.id, g2.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Lamp', groupIds: [g1.id, g2.id] } });
    await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } });
    const { json: r } = await ask(asker, item.id);
    const [note] = await query<{ payload: { asker: unknown } }>(`select payload from notifications where user_id = $1 and kind = 'reveal_requested'`, [grabber.id]);
    expect(note!.payload.asker).toBeNull();
    expect(await incoming(grabber)).toEqual([expect.objectContaining({ id: r.requestId, asker: null })]);
    expect(JSON.stringify(await incoming(grabber))).not.toContain(asker.id);
  });

  it('an accept goes stale when the grab changes hands; the asker may ask the new grabber (normal window)', async () => {
    const { owner, grabber, asker, item } = await setup();
    const b = await user('NewGrabber');
    await joinGroup(b.id, (await call(itemRoute.GET, owner, { params: { id: item.id } })).json.groupIds[0]);
    const { json: r } = await ask(asker, item.id);
    await answer(grabber, r.requestId, 'accepted');
    expect((await asked(asker))[0].revealed).toEqual({ displayName: 'Grabber' });
    expect((await ask(asker, item.id)).status).toBe(409); // same grabber: already told
    await call(grabRoute.DELETE, grabber, { method: 'DELETE', params: { id: item.id } });
    await call(grabRoute.POST, b, { params: { id: item.id }, body: { intent: 'solo' } });
    expect((await asked(asker))[0].revealed).toBeNull();
    expect((await ask(asker, item.id)).status).toBe(429); // new grabber, but still inside the 30-day window
    await query(`update reveal_requests set created_at = now() - interval '31 days' where id = $1`, [r.requestId]);
    expect((await ask(asker, item.id)).status).toBe(201);
  });
});
