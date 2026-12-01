import { afterAll, describe, expect, it, vi } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as groupRoute from '@/app/api/groups/[id]/route';
import * as memberRoute from '@/app/api/groups/[id]/members/[userId]/route';
import * as grabsRoute from '@/app/api/grabs/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as relistRoute from '@/app/api/items/[id]/relist/route';
import * as revealRoute from '@/app/api/items/[id]/reveal/route';
import * as calendarRoute from '@/app/api/gifts/calendar/route';
import * as notificationsRoute from '@/app/api/notifications/route';
import * as occasionsRoute from '@/app/api/occasions/route';
import * as watchesRoute from '@/app/api/watches/route';
import { pool, query, tx } from '@/lib/db';
import { joinGroup } from './groups';
import { jobs } from './jobs';
import { removeAllItemsForUser } from './items';
import { call, drainWishlistJobs, user, type TestUser } from './testkit';

afterAll(() => pool.end());

async function group(admin: TestUser, ...members: TestUser[]): Promise<string> {
  const { json } = await call(groupsRoute.POST, admin, { body: { name: 'Fam' } });
  for (const m of members) await joinGroup(m.id, json.id);
  return json.id;
}

const newItem = async (owner: TestUser, body: Record<string, unknown>) => (await call(itemsRoute.POST, owner, { body: { title: 'Gift', notes: 'same', ...body } })).json;
const grab = (u: TestUser, id: string, body: Record<string, unknown> = {}) => call(grabRoute.POST, u, { params: { id }, body: { intent: 'solo', ...body } });

/** Every owner-facing read of one item, as raw response text, after the worker has run every job. */
async function ownerView(owner: TestUser, id: string, gid: string): Promise<string[]> {
  await drainWishlistJobs();
  return [
    (await call(groupRoute.GET, owner, { params: { id: gid } })).text,
    (await call(itemsRoute.GET, owner, { path: `/api/items?group=${gid}` })).text,
    (await call(itemsRoute.GET, owner, { path: '/api/items?owner=me' })).text,
    (await call(itemRoute.GET, owner, { params: { id } })).text,
    (await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { notes: 'same' } })).text,
    (await call(revealRoute.POST, owner, { params: { id } })).text,
    (await call(calendarRoute.GET, owner, { path: '/api/gifts/calendar?from=2020-01-01&to=2020-12-31' })).text,
    (await call(notificationsRoute.GET, owner)).text,
    (await call(occasionsRoute.GET, owner)).text,
    (await call(watchesRoute.GET, owner)).text,
    (await call(grabsRoute.GET, owner, { path: '/api/grabs?mine' })).text,
  ];
}

describe('A1: owner reads carry no grab data', () => {
  it('owner JSON is byte-identical for 0, 1 and N grabs (group item) and for reserved vs bought (solo)', async () => {
    const owner = await user('Owner');
    const fans = [await user(), await user(), await user()];
    const gid = await group(owner, ...fans);
    const groupItem = await newItem(owner, { groupIds: [gid] });
    const solo = await newItem(owner, { groupIds: [gid] });

    const zero = await ownerView(owner, groupItem.id, gid);
    const soloZero = await ownerView(owner, solo.id, gid);
    expect((await grab(fans[0]!, groupItem.id, { intent: 'start_group', amountCents: 2000, targetCents: 5000 })).status).toBe(201);
    const one = await ownerView(owner, groupItem.id, gid);
    for (const f of fans.slice(1)) await grab(f, groupItem.id, { intent: 'join_group', amountCents: 2000, note: 'hi' });
    await call(grabRoute.PATCH, fans[1]!, { method: 'PATCH', params: { id: groupItem.id }, body: { state: 'bought' } });
    const many = await ownerView(owner, groupItem.id, gid);
    expect(one).toEqual(zero);
    expect(many).toEqual(zero);

    await grab(fans[0]!, solo.id);
    const soloOne = await ownerView(owner, solo.id, gid);
    await call(grabRoute.PATCH, fans[0]!, { method: 'PATCH', params: { id: solo.id }, body: { state: 'bought' } });
    expect(soloOne).toEqual(soloZero);
    expect(await ownerView(owner, solo.id, gid)).toEqual(soloZero);
    expect(zero[3]).not.toMatch(/claim|contributor|funded|grab|viewer/i);
  });

  it('v0.16: the owner can never ask who grabbed it: the same 404 for 0, 1 and N grabbers', async () => {
    const owner = await user('Owner');
    const fans = [await user(), await user(), await user()];
    const gid = await group(owner, ...fans);
    const norm = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TS');
    const seen = [];
    for (const n of [0, 1, 3]) {
      const item = await newItem(owner, { groupIds: [gid] });
      for (const [k, f] of fans.slice(0, n).entries()) await grab(f, item.id, k ? { intent: 'join_group' } : { intent: 'start_group', targetCents: 9000 });
      const post = await call(revealRoute.POST, owner, { params: { id: item.id } });
      await drainWishlistJobs();
      seen.push([post.status, norm(post.text), norm((await call(notificationsRoute.GET, owner)).text)]);
    }
    expect(seen[0]![0]).toBe(404);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });
});

describe('A3: owner actions behave the same regardless of grab state', () => {
  it('delete, unshare and leave give identical responses with and without grabs', async () => {
    const owner = await user();
    const fan = await user();
    const gid = await group(owner, fan);
    const other = await group(owner, fan);
    const [grabbed, untouched] = [await newItem(owner, { groupIds: [gid, other] }), await newItem(owner, { groupIds: [gid, other] })];
    await grab(fan, grabbed.id);

    const unshare = async (id: string) => {
      const r = await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { groupIds: [gid] } });
      return { status: r.status, body: { ...r.json, id: undefined, createdAt: undefined } };
    };
    expect(await unshare(grabbed.id)).toEqual(await unshare(untouched.id));

    const del = async (id: string) => {
      const r = await call(itemRoute.DELETE, owner, { method: 'DELETE', params: { id } });
      return [r.status, r.text];
    };
    expect(await del(grabbed.id)).toEqual(await del(untouched.id));
    expect(await del(grabbed.id)).toEqual([204, '']); // idempotent

    // Grabs persist; notifications to grabbers go through jobs (A3), never inline.
    expect(await query('select 1 from grabs where item_id = $1', [grabbed.id])).toHaveLength(1);
    expect(await query(`select 1 from notifications where user_id = $1 and kind in ('item_removed', 'item_unshared')`, [fan.id])).toHaveLength(0);
    const removedJobs = await query<{ later: boolean }>(
      `select run_at > now() + interval '50 seconds' as later from jobs where kind = 'wishlist.item_removed' and payload->'itemIds' ? $1`,
      [grabbed.id],
    );
    expect(removedJobs).toEqual([{ later: true }]); // settles 1 min so a racing grab has committed

    // Leave: one group where the owner's item is grabbed, one where it isn't.
    const [g1, g2] = [await group(owner, fan), await group(owner, fan)];
    const [i1] = [await newItem(owner, { groupIds: [g1] }), await newItem(owner, { groupIds: [g2] })];
    await grab(fan, i1.id);
    const leave = async (id: string) => {
      const r = await call(memberRoute.DELETE, owner, { method: 'DELETE', params: { id, userId: 'me' } });
      return [r.status, r.text];
    };
    expect(await leave(g1)).toEqual(await leave(g2));
    expect(await leave(other)).toEqual([204, '']);
  });

  it('an owner PATCH does not wait on an open grab transaction (FOR KEY SHARE)', async () => {
    const owner = await user();
    const fan = await user();
    const gid = await group(owner, fan);
    const item = await newItem(owner, { groupIds: [gid] });
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('select 1 from items where id = $1 for key share', [item.id]);
      const patched = call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { title: 'Edited' } });
      const timeout = new Promise((r) => setTimeout(() => r('blocked'), 2000));
      const res = (await Promise.race([patched, timeout])) as { status: number } | 'blocked';
      expect(res).not.toBe('blocked');
      expect((res as { status: number }).status).toBe(200);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('the owner can never set a gift type or goal (v0.12)', async () => {
    const owner = await user();
    const item = await newItem(owner, {});
    for (const extra of [{ mode: 'group' }, { targetCents: 100 }]) {
      expect((await call(itemsRoute.POST, owner, { body: { title: 'x', ...extra } })).status).toBe(400);
      expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: extra })).status).toBe(400);
    }
  });
});

describe('A4: visibility per the view matrix', () => {
  it('drafts, other groups and strangers see nothing (404); owners never see their own items as members', async () => {
    const owner = await user();
    const inGroup = await user();
    const otherGroupOnly = await user();
    const stranger = await user();
    const gid = await group(owner, inGroup);
    await group(owner, otherGroupOnly);
    const shared = await newItem(owner, { groupIds: [gid] });
    const draft = await newItem(owner, {});

    expect((await call(itemRoute.GET, inGroup, { params: { id: shared.id } })).json.viewer).toBe('member');
    for (const u of [otherGroupOnly, stranger]) {
      expect((await call(itemRoute.GET, u, { params: { id: shared.id } })).status).toBe(404);
      expect((await grab(u, shared.id)).status).toBe(404);
    }
    expect((await call(itemRoute.GET, inGroup, { params: { id: draft.id } })).status).toBe(404);
    expect((await grab(inGroup, draft.id)).status).toBe(404);
    expect((await call(itemsRoute.GET, stranger, { path: `/api/items?group=${gid}` })).status).toBe(404);
    expect((await call(itemsRoute.GET, owner, { path: `/api/items?group=${gid}` })).json).toEqual([]);
    expect((await call(itemRoute.PATCH, inGroup, { method: 'PATCH', params: { id: shared.id }, body: { title: 'mine' } })).status).toBe(404);
    expect((await call(itemRoute.DELETE, inGroup, { method: 'DELETE', params: { id: shared.id } })).status).toBe(404);
    expect((await grab(owner, shared.id)).status).toBe(404);
  });

  it('solo: members see claim only; the grabber sees their grab; a second grab is 409', async () => {
    const owner = await user();
    const [a, b] = [await user('A'), await user('B')];
    const gid = await group(owner, a, b);
    const item = await newItem(owner, { groupIds: [gid] });
    expect((await call(itemRoute.GET, b, { params: { id: item.id } })).json.claim).toBe('none');
    const results = await Promise.all([grab(a, item.id, { note: 'got it' }), grab(b, item.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const winner = results[0]!.status === 201 ? a : b;
    const loser = winner === a ? b : a;
    const seen = (await call(itemRoute.GET, loser, { params: { id: item.id } })).json;
    expect(seen).toMatchObject({ viewer: 'member', claim: 'reserved' });
    expect(JSON.stringify(seen)).not.toContain(winner.id);
    expect((await call(itemRoute.GET, winner, { params: { id: item.id } })).json).toMatchObject({ viewer: 'grabber', claim: 'reserved', myGrab: { state: 'reserved' } });
    expect((await grab(a, item.id)).json.error.code).toBe('claim_changed');
  });

  it('group: members see a count; contributors see each other, named only if they share a group', async () => {
    const owner = await user();
    const [a, b, outsider] = [await user('Ann'), await user('Bob'), await user('Oz')];
    const g1 = await group(owner, a, b);
    const g2 = await group(owner, outsider);
    const item = await newItem(owner, { groupIds: [g1, g2] });
    await grab(a, item.id, { intent: 'start_group', amountCents: 1000, note: 'n1', targetCents: 3000 });
    await grab(outsider, item.id, { intent: 'join_group', amountCents: 2000 });

    expect((await call(itemRoute.GET, b, { params: { id: item.id } })).json).toMatchObject({ viewer: 'member', contributors: 2, funded: 'funded' });
    const asA = (await call(itemRoute.GET, a, { params: { id: item.id } })).json;
    expect(asA.viewer).toBe('contributor');
    expect(asA.contributors).toEqual([
      { displayName: 'Ann', state: 'reserved', amountCents: 1000, note: 'n1', isMe: true },
      { displayName: null, state: 'reserved', amountCents: 2000, note: '', isMe: false },
    ]);
    expect(asA.groupIds).toEqual([g1]);

    // A5: any contributor marks it bought for everyone; then it's closed to new contributors.
    await call(grabRoute.PATCH, outsider, { method: 'PATCH', params: { id: item.id }, body: { state: 'bought' } });
    expect((await call(itemRoute.GET, a, { params: { id: item.id } })).json.myGrab.state).toBe('bought');
    expect((await grab(b, item.id, { intent: 'join_group' })).json.error.code).toBe('conflict');
    // A5: one contributor un-marking touches only their own row.
    await call(grabRoute.PATCH, a, { method: 'PATCH', params: { id: item.id }, body: { state: 'reserved' } });
    expect((await call(itemRoute.GET, outsider, { params: { id: item.id } })).json.myGrab.state).toBe('bought');
    expect((await call(itemRoute.GET, a, { params: { id: item.id } })).json).toMatchObject({ myGrab: { state: 'reserved' }, funded: 'bought' });
  });

  it('GET /api/grabs?mine lists my grabs; ungrab removes it', async () => {
    const owner = await user('Olga');
    const a = await user();
    const gid = await group(owner, a);
    const item = await newItem(owner, { groupIds: [gid], url: 'https://shop.example/p' });
    await grab(a, item.id);
    const list = (await call(grabsRoute.GET, a, { path: '/api/grabs?mine' })).json;
    expect(list).toEqual([expect.objectContaining({ item: expect.objectContaining({ id: item.id, owner: { id: owner.id, displayName: 'Olga' }, occasion: null }) })]);
    expect((await call(grabRoute.DELETE, a, { method: 'DELETE', params: { id: item.id } })).status).toBe(204);
    expect((await call(grabsRoute.GET, a, { path: '/api/grabs?mine' })).json).toEqual([]);
    expect((await call(grabRoute.DELETE, a, { method: 'DELETE', params: { id: item.id } })).status).toBe(404);
  });
});

describe('items', () => {
  it('validates input: foreign groups, unknown fields, bad URLs', async () => {
    const owner = await user();
    const stranger = await user();
    const theirs = await group(stranger);
    expect((await call(itemsRoute.POST, owner, { body: { title: 'x', groupIds: [theirs] } })).status).toBe(404);
    expect((await call(itemsRoute.POST, owner, { body: { title: 'x', status: 'past' } })).status).toBe(400);
    expect((await call(itemsRoute.POST, owner, { body: { title: 'x', url: 'javascript:alert(1)' } })).status).toBe(400);
  });

  it('R1: shortener/redirector item URLs are refused on create and edit, with no track job', async () => {
    const owner = await user();
    const before = await query(`select 1 from jobs where kind = 'wishlist.track_item'`);
    const c = await call(itemsRoute.POST, owner, { body: { title: 'x', url: 'https://amzn.to/3AbCdEf' } });
    expect(c.status).toBe(400);
    expect(c.json.error.message).toMatch(/paste the store's own link/);
    const item = await newItem(owner, {});
    const e = await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { url: 'https://bit.ly/x' } });
    expect(e.status).toBe(400);
    expect(e.json.error.message).toMatch(/paste the store's own link/);
    expect(await query(`select 1 from jobs where kind = 'wishlist.track_item'`)).toHaveLength(before.length);
  });

  it('R1: the track job treats a URL trackUrl refuses (legacy shortener item) as done: no throw, no retry', async () => {
    const owner = await user();
    const [it] = await query<{ id: string }>(`insert into items (owner_id, title, url) values ($1, 'x', 'https://bit.ly/legacy') returning id`, [owner.id]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(jobs['wishlist.track_item']!({ itemId: it!.id }, new AbortController().signal)).resolves.toBeUndefined();
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes(it!.id))).toHaveLength(1);
    warn.mockRestore();
    expect((await query<{ product_id: string | null }>('select product_id from items where id = $1', [it!.id]))[0]!.product_id).toBeNull();
    expect((await call(itemsRoute.GET, owner, { path: '/api/items' })).status).toBe(400);
  });

  it('a URL queues a track job; relist clones a past item without grabs', async () => {
    const owner = await user();
    const fan = await user();
    const gid = await group(owner, fan);
    const item = await newItem(owner, { groupIds: [gid], url: 'https://shop.example/p' });
    expect(await query(`select 1 from jobs where kind = 'wishlist.track_item' and payload->>'itemId' = $1`, [item.id])).toHaveLength(1);
    await grab(fan, item.id);
    expect((await call(relistRoute.POST, owner, { params: { id: item.id } })).status).toBe(409);
    await query(`update items set status = 'past', past_at = now() where id = $1`, [item.id]);
    const res = await call(relistRoute.POST, owner, { params: { id: item.id } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ title: 'Gift', status: 'active', groupIds: [gid], occasionId: null });
    expect(res.json.id).not.toBe(item.id);
    expect((await call(itemRoute.GET, fan, { params: { id: res.json.id } })).json.claim).toBe('none');
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { title: 'x' } })).status).toBe(409);
  });

  it('removing every item of a user batches the grabber job at ≤1000 ids', async () => {
    const owner = await user();
    await query(`insert into items (owner_id, title) select $1, 'x' || g from generate_series(1, 1001) g`, [owner.id]);
    await tx((c) => removeAllItemsForUser(owner.id, c));
    const batches = await query<{ n: number }>(
      `select jsonb_array_length(payload->'itemIds') as n from jobs j where kind = 'wishlist.item_removed'
          and exists (select 1 from items i where i.owner_id = $1 and payload->'itemIds' ? i.id::text) order by n desc`,
      [owner.id],
    );
    expect(batches.map((b) => b.n)).toEqual([1000, 1]);
  });
});

describe('v0.12: givers choose the gift type', () => {
  const view = async (u: TestUser, id: string) => (await call(itemRoute.GET, u, { params: { id } })).json;
  const patch = (u: TestUser, id: string, body: Record<string, unknown>) => call(grabRoute.PATCH, u, { method: 'PATCH', params: { id }, body });
  const claims = (id: string) => query<{ mode: string; target_cents: number | null }>('select mode, target_cents from gift_claims where item_id = $1', [id]);

  it('the first giver picks: "I\'ll get it" reserves it solo; a goal starts a group gift others chip into', async () => {
    const owner = await user();
    const [a, b, c] = [await user('Ann'), await user('Bea'), await user('Cy')];
    const gid = await group(owner, a, b, c);
    const [solo, grp] = [await newItem(owner, { groupIds: [gid] }), await newItem(owner, { groupIds: [gid] })];

    expect(await view(b, solo.id)).toMatchObject({ mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' });
    expect((await grab(a, solo.id)).status).toBe(201);
    expect(await view(b, solo.id)).toMatchObject({ mode: 'solo', claim: 'reserved' });

    // Bodies that don't fit their intent are 400 before any state is read.
    const bad: Record<string, unknown>[] = [
      {},
      { intent: 'any' },
      { intent: 'start_group' },
      { intent: 'solo', targetCents: 100 },
      { intent: 'solo', amountCents: 100 },
      { intent: 'join_group', targetCents: 100 },
      ...[0, -1, 1.5, 1_000_000_001, 'x', null].map((t) => ({ intent: 'start_group', targetCents: t })),
    ];
    for (const body of bad) expect((await call(grabRoute.POST, a, { params: { id: grp.id }, body })).status).toBe(400);
    expect((await grab(a, grp.id, { intent: 'start_group', targetCents: 6000, amountCents: 2000, note: 'started' })).status).toBe(201);
    expect(await view(b, grp.id)).toMatchObject({ mode: 'group', targetCents: 6000, viewer: 'member', contributors: 1, funded: 'open' });
    expect((await grab(b, grp.id, { intent: 'join_group', amountCents: 4000 })).status).toBe(201);
    expect(await view(a, grp.id)).toMatchObject({
      viewer: 'contributor',
      funded: 'funded',
      contributors: [
        { displayName: 'Ann', amountCents: 2000, note: 'started', isMe: true },
        { displayName: 'Bea', amountCents: 4000, isMe: false },
      ],
    });

    // The last one out releases the claim: the item is available again for either choice.
    for (const u of [a, b]) expect((await call(grabRoute.DELETE, u, { method: 'DELETE', params: { id: grp.id } })).status).toBe(204);
    expect(await claims(grp.id)).toEqual([]);
    expect(await view(c, grp.id)).toMatchObject({ mode: 'solo', claim: 'none' });
  });

  it('an intent that no longer matches the claim is 409 claim_changed and changes nothing', async () => {
    const owner = await user();
    const [a, b] = [await user(), await user()];
    const gid = await group(owner, a, b);
    const changed = async (u: TestUser, id: string, body: Record<string, unknown>) => {
      const r = await grab(u, id, body);
      expect([r.status, r.json.error.code]).toEqual([409, 'claim_changed']);
    };
    const free = await newItem(owner, { groupIds: [gid] });
    await changed(b, free.id, { intent: 'join_group', amountCents: 100 }); // nothing to join
    expect(await claims(free.id)).toEqual([]);

    const solo = await newItem(owner, { groupIds: [gid] });
    await grab(a, solo.id);
    for (const body of [{ intent: 'solo' }, { intent: 'start_group', targetCents: 100 }, { intent: 'join_group' }]) await changed(b, solo.id, body);

    const grp = await newItem(owner, { groupIds: [gid] });
    await grab(a, grp.id, { intent: 'start_group', targetCents: 500 });
    for (const body of [{ intent: 'solo' }, { intent: 'start_group', targetCents: 100 }]) await changed(b, grp.id, body);
    expect(await claims(grp.id)).toEqual([{ mode: 'group', target_cents: 500 }]);

    // join_group arriving after the last contributor left: 409, never a solo reservation.
    expect((await call(grabRoute.DELETE, a, { method: 'DELETE', params: { id: grp.id } })).status).toBe(204);
    await changed(b, grp.id, { intent: 'join_group', amountCents: 100 });
    await changed(b, grp.id, { intent: 'join_group' });
    expect(await claims(grp.id)).toEqual([]);
    expect(await query('select 1 from grabs where item_id = $1', [grp.id])).toEqual([]);
    expect(await view(b, grp.id)).toMatchObject({ mode: 'solo', claim: 'none' });
  });

  it('only the solo grabber can turn a reservation into a group gift (others 404); note and row carry over', async () => {
    const owner = await user();
    const [a, b, outsider] = [await user('Ann'), await user('Bea'), await user()];
    const gid = await group(owner, a, b);
    const item = await newItem(owner, { groupIds: [gid] });
    const mine = (await grab(a, item.id, { note: 'got it' })).json;

    for (const u of [b, owner, outsider]) expect((await patch(u, item.id, { targetCents: 8000 })).status).toBe(404);
    expect(await claims(item.id)).toEqual([{ mode: 'solo', target_cents: null }]);

    const conv = await patch(a, item.id, { targetCents: 8000, amountCents: 3000 });
    expect(conv.status).toBe(200);
    expect(conv.json).toMatchObject({ id: mine.id, state: 'reserved', note: 'got it', amountCents: 3000 });
    expect(await view(b, item.id)).toMatchObject({ mode: 'group', targetCents: 8000, viewer: 'member', contributors: 1, funded: 'open' });
    expect((await grab(b, item.id, { intent: 'join_group', amountCents: 5000 })).status).toBe(201);
    expect(await view(a, item.id)).toMatchObject({ mode: 'group', viewer: 'contributor', funded: 'funded' });
    expect((await call(grabsRoute.GET, a, { path: '/api/grabs?mine' })).json[0].item.mode).toBe('group');
    expect((await patch(outsider, item.id, { targetCents: 1 })).status).toBe(404);

    // A bought reservation stays solo.
    const done = await newItem(owner, { groupIds: [gid] });
    await grab(b, done.id);
    await patch(b, done.id, { state: 'bought' });
    expect((await patch(b, done.id, { targetCents: 100 })).status).toBe(409);
    expect(await claims(done.id)).toEqual([{ mode: 'solo', target_cents: null }]);
  });

  it('the goal can be reset on an open group gift, but not on a past item or a bought gift (409)', async () => {
    const owner = await user();
    const [a, b] = [await user(), await user()];
    const gid = await group(owner, a, b);

    const archived = await newItem(owner, { groupIds: [gid] });
    await grab(a, archived.id);
    await query(`update items set status = 'past', past_at = now() where id = $1`, [archived.id]);
    const late = await patch(a, archived.id, { targetCents: 5000 });
    expect([late.status, late.json.error.code]).toEqual([409, 'conflict']);
    expect(await claims(archived.id)).toEqual([{ mode: 'solo', target_cents: null }]);
    expect((await patch(a, archived.id, { state: 'bought' })).status).toBe(200); // other edits still work

    const grp = await newItem(owner, { groupIds: [gid] });
    await grab(a, grp.id, { intent: 'start_group', targetCents: 4000 });
    await grab(b, grp.id, { intent: 'join_group', amountCents: 1000 });
    expect((await patch(b, grp.id, { targetCents: 6000 })).status).toBe(200); // any contributor, while open
    expect(await claims(grp.id)).toEqual([{ mode: 'group', target_cents: 6000 }]);
    await patch(a, grp.id, { state: 'bought' });
    const settled = await patch(b, grp.id, { targetCents: 9000 });
    expect([settled.status, settled.json.error.code]).toEqual([409, 'conflict']);
    expect(await claims(grp.id)).toEqual([{ mode: 'group', target_cents: 6000 }]);
  });

  it('racing first givers end in one claim; a conversion racing a chip-in stays consistent', async () => {
    const owner = await user();
    const [a, b] = [await user(), await user()];
    const gid = await group(owner, a, b);
    for (let n = 0; n < 5; n++) {
      const item = await newItem(owner, { groupIds: [gid] });
      const [ra, rb] = await Promise.all([grab(a, item.id), grab(b, item.id, { intent: 'start_group', targetCents: 5000, amountCents: 100 })]);
      expect([ra.status, rb.status].sort()).toEqual([201, 409]);
      expect([ra, rb].find((r) => r.status === 409)!.json.error.code).toBe('claim_changed');
      const grabs = await query<{ mode: string }>('select mode from grabs where item_id = $1', [item.id]);
      expect(grabs).toHaveLength(1);
      expect(await claims(item.id)).toEqual([{ mode: ra.status === 201 ? 'solo' : 'group', target_cents: ra.status === 201 ? null : 5000 }]);
      expect(grabs[0]!.mode).toBe(ra.status === 201 ? 'solo' : 'group');
    }
    for (let n = 0; n < 5; n++) {
      const item = await newItem(owner, { groupIds: [gid] });
      await grab(a, item.id);
      const [conv, chip] = await Promise.all([patch(a, item.id, { targetCents: 5000 }), grab(b, item.id, { intent: 'join_group', amountCents: 100 })]);
      expect(conv.status).toBe(200);
      expect([201, 409]).toContain(chip.status);
      if (chip.status === 409) expect(chip.json.error.code).toBe('claim_changed');
      const grabs = await query<{ mode: string }>('select mode from grabs where item_id = $1', [item.id]);
      expect(grabs.map((g) => g.mode)).toEqual(chip.status === 201 ? ['group', 'group'] : ['group']);
      expect(await claims(item.id)).toEqual([{ mode: 'group', target_cents: 5000 }]);
    }
  });
});
