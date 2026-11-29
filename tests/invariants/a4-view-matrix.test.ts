// A4: grab state is visible only per the contract's view matrix. Authz failures are 404 (H9).
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import { type Actor, type Json, api, grab, group, item, missing, user } from '../helpers/api';

afterAll(() => pool.end());

const list = (json: Json): Json[] => (Array.isArray(json) ? json : (json?.items ?? []));
const inGroup = async (g: string, as: Actor, id: string) => list((await api('GET', `/api/items?group=${g}`, { as })).json).find((x) => x.id === id);
const one = (id: string, as: Actor) => api('GET', `/api/items/${id}`, { as });

describe('A4 view matrix', () => {
  it.skipIf(missing('GET /api/items?group=x', 'GET /api/items/x', 'POST /api/items/x/grab'))('solo item: member sees claim only, grabber sees own grab', async () => {
    const [owner, member, grabber] = [await user(), await user(), await user({ name: 'Secret Santa Solo' })];
    const g = await group(owner, [member, grabber]);
    const id = await item(owner, { groups: [g] });

    expect((await inGroup(g, member, id))?.claim).toBe('none');
    await grab(id, grabber, { note: 'hidden note' });

    for (const view of [await inGroup(g, member, id), (await one(id, member)).json]) {
      expect(view).toMatchObject({ mode: 'solo', viewer: 'member', claim: 'reserved' });
      const s = JSON.stringify(view);
      for (const leak of [grabber.id, grabber.displayName, 'hidden note']) expect(s).not.toContain(leak);
      expect(view).not.toHaveProperty('myGrab');
    }
    const mine = (await one(id, grabber)).json;
    expect(mine).toMatchObject({ viewer: 'grabber', claim: 'reserved', myGrab: { state: 'reserved', note: 'hidden note' } });
  });

  it.skipIf(missing('GET /api/items?group=x', 'GET /api/items/x', 'POST /api/items/x/grab'))(
    'group item: member sees a count, contributors see each other only when they share a group',
    async () => {
      const owner = await user();
      const [a, b, bystander] = [await user({ name: 'Contrib A' }), await user({ name: 'Contrib B' }), await user()];
      const g1 = await group(owner, [a, bystander]);
      const g2 = await group(owner, [b]); // b shares no group with a
      const id = await item(owner, { groups: [g1, g2] });
      await grab(id, a, { intent: 'start_group', amountCents: 3000, note: 'a note', targetCents: 10000 });
      await grab(id, b, { intent: 'join_group', amountCents: 2000, note: 'b note' });

      const seen = (await one(id, bystander)).json;
      expect(seen).toMatchObject({ mode: 'group', viewer: 'member', contributors: 2 });
      expect(['open', 'funded', 'bought']).toContain(seen.funded);
      for (const leak of ['Contrib A', 'Contrib B', 'a note', 'b note', a.id, b.id]) expect(JSON.stringify(seen)).not.toContain(leak);

      const asA = (await one(id, a)).json;
      expect(asA.viewer).toBe('contributor');
      expect(asA.contributors).toHaveLength(2);
      const other = asA.contributors.find((c: Json) => !c.isMe);
      expect(other.displayName).toBeNull(); // b shares no group with a
      expect(other).toMatchObject({ amountCents: 2000, note: 'b note' });
      expect(JSON.stringify(asA)).not.toContain(b.id);
    },
  );

  it.skipIf(missing('GET /api/items?group=x', 'GET /api/items/x'))('member of another of the owner’s groups gets 404, not 403', async () => {
    const owner = await user();
    const [inside, outside] = [await user(), await user()];
    const shared = await group(owner, [inside]);
    const other = await group(owner, [outside]);
    const id = await item(owner, { groups: [shared] });
    expect((await one(id, outside)).status).toBe(404);
    expect(await inGroup(other, outside, id)).toBeUndefined();
    // Not a member of `shared` at all: listing it is a 404 too.
    expect((await api('GET', `/api/items?group=${shared}`, { as: outside })).status).toBe(404);
  });

  it.skipIf(missing('GET /api/items/x', 'POST /api/items/x/grab'))('private draft (zero groups) is invisible and not grabbable', async () => {
    const owner = await user();
    const friend = await user();
    await group(owner, [friend]);
    const id = await item(owner, { groups: [] });
    expect((await one(id, friend)).status).toBe(404);
    expect((await api('POST', `/api/items/${id}/grab`, { as: friend, body: { intent: 'solo' } })).status).toBe(404);
  });

  it.skipIf(missing('GET /api/items/x', 'GET /api/items?group=x'))('admin role grants nothing extra (A8)', async () => {
    const owner = await user();
    const admin = await user({ role: 'admin' });
    const grabber = await user();
    const g = await group(owner, [grabber]);
    const id = await item(owner, { groups: [g] });
    await grab(id, grabber);
    expect((await one(id, admin)).status).toBe(404);
    expect((await api('GET', `/api/items?group=${g}`, { as: admin })).status).toBe(404);
  });

  it.skipIf(missing('GET /api/items?group=x'))('member listing never includes the viewer’s own items in member form', async () => {
    const owner = await user();
    const grabber = await user();
    const g = await group(owner, [grabber]);
    const id = await item(owner, { groups: [g] });
    await grab(id, grabber);
    const own = await inGroup(g, owner, id);
    if (own) for (const k of ['claim', 'contributors', 'funded', 'myGrab', 'viewer']) expect(own).not.toHaveProperty(k);
  });

  it.skipIf(missing('GET /api/grabs?mine'))('shopping list shows only the viewer’s own grabs', async () => {
    const owner = await user();
    const [me, them] = [await user(), await user()];
    const g = await group(owner, [me, them]);
    const mine = await item(owner, { groups: [g] });
    const theirs = await item(owner, { groups: [g] });
    await grab(mine, me);
    await grab(theirs, them);
    const rows = list((await api('GET', '/api/grabs?mine', { as: me })).json);
    expect(rows.map((r) => r.item.id)).toEqual([mine]);
  });
});
