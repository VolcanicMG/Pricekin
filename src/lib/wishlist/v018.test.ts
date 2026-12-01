import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Other suites connect AI in the shared test DB; here AI is off and the agent fails closed, deterministically.
vi.mock('@/lib/ai/config', async (orig) => ({ ...(await orig<typeof import('@/lib/ai/config')>()), getAiConfig: async () => ({ provider: null, model: null, dailyPerUser: 0, dailyGlobal: 0 }) }));
vi.mock('@/lib/ai/agent', async (orig) => {
  const real = await orig<typeof import('@/lib/ai/agent')>();
  return { ...real, runAgent: async () => { throw new real.AgentFailed('off'); } };
});
import * as groupsRoute from '@/app/api/groups/route';
import * as grabsRoute from '@/app/api/grabs/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as storeLinksRoute from '@/app/api/items/[id]/store-links/route';
import { getDealStats } from '@/lib/deals/stats';
import { pool, query } from '@/lib/db';
import { MAX_TRACKED_PER_USER } from '@/lib/ingest/caps';
import { trackUrl } from '@/lib/ingest/track';
import { joinGroup } from './groups';
import { jobs } from './jobs';
import { STORE_LINKS_AI_NOTE } from './storeLinks';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());
const sig = new AbortController().signal;

async function group(admin: TestUser, ...members: TestUser[]): Promise<string> {
  const { json } = await call(groupsRoute.POST, admin, { body: { name: 'Fam' } });
  for (const m of members) await joinGroup(m.id, json.id);
  return json.id;
}

/** A fresh (<30 d) listing for `url`, tracked by `by`, with one price point. */
async function priced(url: string, by: string, cents: number): Promise<{ productId: string; listingId: string }> {
  const r = await trackUrl(url, by);
  await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), $2, true)', [r.listingId, cents]);
  return r;
}

/** Owner's item with a URL, linked by the track job like the worker would. */
async function linkedItem(owner: TestUser, gid: string, url: string): Promise<string> {
  const { json } = await call(itemsRoute.POST, owner, { body: { title: 'Headphones', url, groupIds: [gid] } });
  await jobs['wishlist.track_item']!({ itemId: json.id }, sig);
  return json.id;
}

describe('v0.18 A7 exception: an item\'s own listing', () => {
  it('a giver sees the price of the item\'s listing at once, only through item reads; catalog visibility is unchanged', async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const stranger = await user('Stranger');
    const gid = await group(owner, giver);
    const url = `https://shop-${randomUUID()}.example/p/${randomUUID()}`;
    const id = await linkedItem(owner, gid, url);
    const [{ listing_id: lid, product_id: pid }] = await query<{ listing_id: string; product_id: string }>(
      'select l.id as listing_id, i.product_id from items i join listings l on l.url = i.url where i.id = $1',
      [id],
    ) as [{ listing_id: string; product_id: string }];
    await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), 19900, true)', [lid]);
    // someone else's fresh listing on the same product, cheaper: still hidden from the giver (A7 as before)
    const other = await user('Other');
    const [{ id: lid2 }] = await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, created_by) values ($1, 'other.example', $2, $3) returning id",
      [pid, `https://other.example/${randomUUID()}`, other.id],
    ) as [{ id: string }];
    await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), 9900, true)', [lid2]);

    const viaGroup = (await call(itemsRoute.GET, giver, { path: `/api/items?group=${gid}` })).json.find((i: { id: string }) => i.id === id);
    expect(viaGroup.product).toMatchObject({ cents: 19900 });
    expect((await call(itemRoute.GET, giver, { params: { id } })).json.product).toMatchObject({ cents: 19900 });
    // the grabber's shopping list reads the same way
    expect((await call(grabRoute.POST, giver, { params: { id }, body: { intent: 'solo' } })).status).toBe(201);
    const mine = (await call(grabsRoute.GET, giver, { path: '/api/grabs?mine' })).json.find((g: { item: { id: string } }) => g.item.id === id);
    expect(mine.item.product).toMatchObject({ cents: 19900 });
    // the owner tracks it (track job), so the owner sees the same price; nothing grab-related changes that
    expect((await call(itemRoute.GET, owner, { params: { id } })).json.product).toMatchObject({ cents: 19900 });

    // general catalog reads stay viewer-relative: the giver neither created nor tracks the listing
    expect((await getDealStats(pid, giver.id)).current).toBeNull();
    // and nobody outside the item's groups gets anything
    expect((await call(itemRoute.GET, stranger, { params: { id } })).status).toBe(404);
  });
});

describe('v0.18 find a store link', () => {
  it('owner-only catalog matches with a store link; members and strangers get 404; nothing is written', async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const stranger = await user('Stranger');
    const gid = await group(owner, giver);
    const word = `zq${randomUUID().slice(0, 8)}`;
    const url = `https://store-${randomUUID()}.example/${word}-kettle`;
    const p = await priced(url, owner.id, 4500);
    await query('update products set title = $2 where id = $1', [p.productId, `${word} kettle`]);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: `${word} kettle`, groupIds: [gid] } });

    const r = await call(storeLinksRoute.GET, owner, { params: { id: item.id } });
    expect(r.status).toBe(200);
    expect(r.json.aiReady).toBe(false);
    expect(r.json.cards.map((c: { productId: string; storeUrl: string }) => [c.productId, c.storeUrl])).toEqual([[p.productId, url]]);
    for (const u of [giver, stranger]) {
      expect((await call(storeLinksRoute.GET, u, { params: { id: item.id } })).status).toBe(404);
      expect((await call(storeLinksRoute.POST, u, { params: { id: item.id } })).status).toBe(404);
    }
    // no AI connected: the agent fails closed, catalog cards + a note
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ai = await call(storeLinksRoute.POST, owner, { params: { id: item.id } });
    warn.mockRestore();
    expect(ai.status).toBe(200);
    expect(ai.json).toMatchObject({ aiNote: STORE_LINKS_AI_NOTE, aiReady: false });
    expect(ai.json.cards).toHaveLength(1);
    expect((await query<{ url: string | null }>('select url from items where id = $1', [item.id]))[0]!.url).toBeNull();
    // picking one is the normal update path, which queues auto-tracking
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { url } })).status).toBe(200);
    expect(await query(`select 1 from jobs where kind = 'wishlist.track_item' and payload->>'itemId' = $1`, [item.id])).toHaveLength(1);
  });

  it('a past or unknown item is 404 too', async () => {
    const owner = await user();
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'x' } });
    await query(`update items set status = 'past', past_at = now() where id = $1`, [item.id]);
    expect((await call(storeLinksRoute.GET, owner, { params: { id: item.id } })).status).toBe(404);
    expect((await call(storeLinksRoute.GET, owner, { params: { id: randomUUID() } })).status).toBe(404);
  });
});

describe('v0.18 untracked items and the tracking limit', () => {
  /** What the worker does: run the queued track job for this item and delete its row. */
  const runTrackJob = async (itemId: string) => {
    await jobs['wishlist.track_item']!({ itemId }, sig);
    await query(`delete from jobs where kind = 'wishlist.track_item' and payload->>'itemId' = $1`, [itemId]);
  };
  const note = async (u: TestUser, id: string) => (await call(itemRoute.GET, u, { params: { id } })).json.trackNote;

  it('cap note while at the limit; still "untracked" (not gone) after untracking one; Track now re-queues and links; members never see it', async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const gid = await group(owner, giver);
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    const tag = randomUUID();
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $1, 'bulk-wl.test', 'https://bulk-wl.test/' || g || '-' || $3::text from generate_series(1, $2::int) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $4 from l`,
      [p!.id, MAX_TRACKED_PER_USER, tag, owner.id],
    );
    const url = `https://shop-${randomUUID()}.example/p/x`;
    const { json: created } = await call(itemsRoute.POST, owner, { body: { title: 'Lamp', url, groupIds: [gid] } });
    expect(created.trackNote).toBeNull(); // job queued
    await runTrackJob(created.id);
    expect(await note(owner, created.id)).toBe('track_limit');
    expect((await call(itemRoute.GET, giver, { params: { id: created.id } })).json).not.toHaveProperty('trackNote');

    await query('delete from listing_trackers where user_id = $1 and listing_id = (select id from listings where url = $2)', [owner.id, `https://bulk-wl.test/1-${tag}`]);
    expect(await note(owner, created.id)).toBe('untracked');
    // Track now = re-save the same URL: re-queues the job, the note hides while it's pending
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: created.id }, body: { url } })).status).toBe(200);
    expect(await note(owner, created.id)).toBeNull();
    await runTrackJob(created.id);
    const after = (await call(itemRoute.GET, owner, { params: { id: created.id } })).json;
    expect([after.trackNote, typeof after.productId]).toEqual([null, 'string']);
    await query("delete from listings where retailer = 'bulk-wl.test'");
  });

  it('a parked (dead) track job counts as nothing queued', async () => {
    const owner = await user();
    const { json: created } = await call(itemsRoute.POST, owner, { body: { title: 'x', url: `https://shop-${randomUUID()}.example/p/y` } });
    await query(`update jobs set run_at = 'infinity' where kind = 'wishlist.track_item' and payload->>'itemId' = $1`, [created.id]);
    expect(await note(owner, created.id)).toBe('untracked');
  });
});

describe('v0.18 each item prices from its own listing', () => {
  it('two items on one product with different listings never show each other\'s price', async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const gid = await group(owner, giver);
    const urlA = `https://a-${randomUUID()}.example/p/${randomUUID()}`;
    const urlB = `https://b-${randomUUID()}.example/p/${randomUUID()}`;
    const a = await linkedItem(owner, gid, urlA);
    const b = await linkedItem(owner, gid, urlB);
    // put both listings on one product (as a trusted merge would), then price them differently
    const [{ product_id: pid }] = await query<{ product_id: string }>('select product_id from items where id = $1', [a]) as [{ product_id: string }];
    await query('update listings set product_id = $1 where url = $2', [pid, urlB]);
    await query('update items set product_id = $1 where id = $2', [pid, b]);
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) select id, now(), case when url = $1 then 5000 else 3000 end, true from listings where url in ($1, $2)", [urlA, urlB]);
    for (const viewer of [owner, giver]) {
      const list = (await call(itemsRoute.GET, viewer, { path: viewer === owner ? '/api/items?owner=me' : `/api/items?group=${gid}` })).json;
      const cents = (id: string) => list.find((i: { id: string }) => i.id === id).product.cents;
      expect([cents(a), cents(b)]).toEqual([5000, 3000]);
    }
  });
});
