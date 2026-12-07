import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import * as listRoute from '@/app/api/manual/route';
import * as entryRoute from '@/app/api/manual/[id]/route';
import * as pricesRoute from '@/app/api/manual/[id]/prices/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as grabsRoute from '@/app/api/grabs/route';
import { deleteAccount } from '@/lib/auth/account';
import { pool, query } from '@/lib/db';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';

afterAll(() => pool.end());

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

async function entry(as: TestUser, body: Record<string, unknown> = { title: 'Floor lamp', store: 'Costco' }): Promise<string> {
  const r = await call(listRoute.POST, as, { body });
  expect(r.status).toBe(201);
  return r.json.id;
}

describe('v0.26 manual entries: owner-only (H9)', () => {
  it('another user gets 404 on every route; lists hold only your own', async () => {
    const owner = await user('Owner');
    const other = await user('Other');
    const id = await entry(owner, { title: 'Floor lamp', store: 'Costco', price: { cents: 4999 } });
    const [{ observed_at: at }] = (await query<{ observed_at: Date }>('select observed_at from manual_prices where entry_id = $1', [id])) as [{ observed_at: Date }];
    const params = { id };

    expect((await call(entryRoute.GET, other, { params })).status).toBe(404);
    expect((await call(entryRoute.PATCH, other, { method: 'PATCH', params, body: { title: 'mine now' } })).status).toBe(404);
    expect((await call(entryRoute.DELETE, other, { method: 'DELETE', params })).status).toBe(404);
    expect((await call(pricesRoute.POST, other, { params, body: { cents: 1 } })).status).toBe(404);
    expect((await call(pricesRoute.DELETE, other, { method: 'DELETE', params, path: `/api/manual/${id}/prices?at=${at.toISOString()}` })).status).toBe(404);
    // a malformed id is just another thing that doesn't exist
    expect((await call(entryRoute.GET, owner, { params: { id: 'nope' } })).status).toBe(404);

    expect((await call(listRoute.GET, other)).json).toEqual([]);
    const mine = (await call(listRoute.GET, owner)).json;
    expect(mine.map((e: { id: string }) => e.id)).toEqual([id]);
    expect(mine[0]).toMatchObject({ title: 'Floor lamp', store: 'Costco', current: { cents: 4999, inStock: true } });
    // nothing changed for the owner
    const page = (await call(entryRoute.GET, owner, { params })).json;
    expect(page).toMatchObject({ title: 'Floor lamp', prices: [{ cents: 4999 }] });
  });

  it('remove is a hard delete (prices too); a mistaken price can be deleted', async () => {
    const owner = await user();
    const id = await entry(owner, { title: 'Desk', price: { cents: 100 } });
    const add = await call(pricesRoute.POST, owner, { params: { id }, body: { cents: 90000, observedAt: ago(1), note: 'typo' } });
    expect(add.status).toBe(201);
    const at = (await call(entryRoute.GET, owner, { params: { id } })).json.prices.find((p: { note: string }) => p.note === 'typo').observedAt;
    expect((await call(pricesRoute.DELETE, owner, { method: 'DELETE', params: { id }, path: `/api/manual/${id}/prices?at=${encodeURIComponent(at)}` })).status).toBe(204);
    expect((await call(entryRoute.GET, owner, { params: { id } })).json.prices.map((p: { cents: number }) => p.cents)).toEqual([100]);
    // same instant twice → 409
    const now = new Date(Date.now() - 1000).toISOString();
    expect((await call(pricesRoute.POST, owner, { params: { id }, body: { cents: 1, observedAt: now } })).status).toBe(201);
    expect((await call(pricesRoute.POST, owner, { params: { id }, body: { cents: 2, observedAt: now } })).status).toBe(409);

    expect((await call(entryRoute.DELETE, owner, { method: 'DELETE', params: { id } })).status).toBe(204);
    expect((await call(entryRoute.GET, owner, { params: { id } })).status).toBe(404);
    expect((await call(listRoute.GET, owner)).json).toEqual([]);
    // nothing left behind to pile up past the cap
    expect(await query('select 1 from manual_entries where id = $1', [id])).toEqual([]);
    expect(await query('select 1 from manual_prices where entry_id = $1', [id])).toEqual([]);
  });
});

describe('v0.26 manual entries: input (H10, R1)', () => {
  it('caps, unknown fields, price bounds and dates are 400', async () => {
    const u = await user();
    const bad = async (body: unknown) => (await call(listRoute.POST, u, { body })).status;
    expect(await bad({ title: 'x', extra: 1 })).toBe(400);
    expect(await bad({ title: 'x'.repeat(301) })).toBe(400);
    expect(await bad({ store: 'Costco' })).toBe(400); // no title, no listing to take it from
    expect(await bad({ title: 'x', store: 's'.repeat(101) })).toBe(400);
    expect(await bad({ title: 'x', notes: 'n'.repeat(2001) })).toBe(400);
    expect(await bad({ title: 'x', url: 'javascript:alert(1)' })).toBe(400);
    expect(await bad({ title: 'x', url: 'https://bit.ly/abc' })).toBe(400);
    expect(await bad({ title: 'x', price: { cents: -1 } })).toBe(400);
    expect(await bad({ title: 'x', price: { cents: 1_000_000_001 } })).toBe(400);
    expect(await bad({ title: 'x', price: { cents: 1.5 } })).toBe(400);

    const id = await entry(u, { title: 'Chair' });
    const price = async (body: unknown) => (await call(pricesRoute.POST, u, { params: { id }, body })).status;
    expect(await price({ cents: 100, note: 'n'.repeat(201) })).toBe(400);
    expect(await price({ cents: 100, observedAt: new Date(Date.now() + DAY).toISOString() })).toBe(400);
    expect(await price({ cents: 100, observedAt: 'yesterday' })).toBe(400);
    expect(await price({ cents: 100, observedAt: '1999-01-01T00:00:00Z' })).toBe(400);
    // no zone = server-local time: refused; an explicit offset is fine
    expect(await price({ cents: 100, observedAt: '2026-01-01T00:00:00' })).toBe(400);
    expect(await price({ cents: 100, observedAt: '2026-01-01T00:00:00.000+02:00' })).toBe(201);
    expect(await price({ cents: 100, sneaky: true })).toBe(400);
    expect((await call(entryRoute.PATCH, u, { method: 'PATCH', params: { id }, body: { userId: 'x' } })).status).toBe(400);
  });

  it('cleans URLs and text', async () => {
    const u = await user();
    const r = await call(listRoute.POST, u, { body: { title: 'Lamp\u202E\u0007 ', store: 'Shop', url: 'https://shop.example/p/1?utm_source=x&fbclid=aff&color=red' } });
    expect(r.json.title).toBe('Lamp ');
    expect(r.json.url).toBe('https://shop.example/p/1?color=red');
    const p = await call(entryRoute.PATCH, u, { method: 'PATCH', params: { id: r.json.id }, body: { url: 'https://shop.example/p/2?gclid=1', targetPriceCents: 500 } });
    expect(p.json).toMatchObject({ url: 'https://shop.example/p/2', targetPriceCents: 500 });
  });
});

describe('v0.26 manual entries: prices, target and deal stats', () => {
  it('deal stats come from your own prices only, with the catalog formula', async () => {
    const u = await user();
    const id = await entry(u, { title: 'Stand mixer', store: 'Local shop', targetPriceCents: 20000 });
    let page = (await call(entryRoute.GET, u, { params: { id } })).json;
    expect(page.deal).toMatchObject({ productId: id, current: null, verdict: 'unknown', otherRetailers: [], historyDays: 0 });
    expect(page.targetReached).toBe(false);

    // 40 days of prices around $300, then today's $220: ≥30 days and ≥5 points → the full formula runs
    for (const [d, c] of [[40, 30000], [32, 31000], [24, 29900], [16, 30500], [8, 29500]] as const) {
      expect((await call(pricesRoute.POST, u, { params: { id }, body: { cents: c, observedAt: ago(d) } })).status).toBe(201);
    }
    const last = await call(pricesRoute.POST, u, { params: { id }, body: { cents: 22000, listCents: 34900 } });
    expect(last.json).toMatchObject({ current: { cents: 22000, listCents: 34900 }, targetReached: false });
    page = (await call(entryRoute.GET, u, { params: { id } })).json;
    expect(page.deal).toMatchObject({ current: { cents: 22000, retailer: 'Local shop', listingId: id, inStock: true }, listCents: 34900, verdict: 'buy', historyDays: 40 });
    expect(page.deal.windows[0]).toMatchObject({ days: 30, lowCents: 22000 });
    expect(page.prices).toHaveLength(6);
    expect(page.prices[0].cents).toBe(22000); // newest first

    // at or under the target → reached
    await call(pricesRoute.POST, u, { params: { id }, body: { cents: 20000 } });
    expect((await call(listRoute.GET, u)).json[0]).toMatchObject({ targetReached: true, current: { cents: 20000 } });
    // nothing reached the shared catalog
    expect((await query('select 1 from products where title = $1', ['Stand mixer'])).length).toBe(0);
  });

  it('"track this manually instead" prefills from a tracked listing and leaves the listing untouched', async () => {
    const u = await user();
    const stranger = await user();
    const url = `https://store-${randomUUID()}.example/p/1`;
    const [{ id: pid }] = (await query<{ id: string }>("insert into products (title) values ('Garden hose 50 ft') returning id")) as [{ id: string }];
    const [{ id: lid }] = (await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, status, created_by) values ($1, 'store.example', $2, 'blocked', $3) returning id",
      [pid, url, u.id],
    )) as [{ id: string }];
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [lid, u.id]);
    await query('insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents) values ($1, now() - interval \'3 days\', 3499, true, 4999)', [lid]);
    const snap = async () => JSON.stringify([
      await query('select * from listings where id = $1', [lid]),
      await query('select * from price_points where listing_id = $1', [lid]),
      await query('select * from listing_trackers where listing_id = $1', [lid]),
      await query('select * from products where id = $1', [pid]),
    ]);
    const before = await snap();

    // only a tracker may copy it
    expect((await call(listRoute.POST, stranger, { body: { fromListingId: lid } })).status).toBe(404);
    const r = await call(listRoute.POST, u, { body: { fromListingId: lid } });
    expect(r.status).toBe(201);
    // R1: a blocked listing's link was never vouched, so it isn't copied (title, store and price are)
    expect(r.json).toMatchObject({ title: 'Garden hose 50 ft', store: 'store.example', url: null, current: { cents: 3499, listCents: 4999 } });
    // explicit fields win over the prefill
    const r2 = await call(listRoute.POST, u, { body: { fromListingId: lid, title: 'Hose', store: 'Hardware store' } });
    expect(r2.json).toMatchObject({ title: 'Hose', store: 'Hardware store' });
    expect(await snap()).toBe(before);

    // a vouched listing (ok, with a price) does carry its link over
    const okUrl = `https://store-${randomUUID()}.example/p/2`;
    const [{ id: okId }] = (await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, status, created_by) values ($1, 'store.example', $2, 'ok', $3) returning id",
      [pid, okUrl, u.id],
    )) as [{ id: string }];
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [okId, u.id]);
    await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), 3299, true)', [okId]);
    expect((await call(listRoute.POST, u, { body: { fromListingId: okId } })).json).toMatchObject({ url: okUrl, current: { cents: 3299 } });
  });

  it('an old typed price says it may have changed', async () => {
    const u = await user();
    const id = await entry(u, { title: 'Bike' });
    await call(pricesRoute.POST, u, { params: { id }, body: { cents: 50000, observedAt: ago(20) } });
    const stale = (await call(entryRoute.GET, u, { params: { id } })).json.deal.reasons;
    expect(stale).toContain('Your latest price is 20 days old, so it may have changed since.');
    await call(pricesRoute.POST, u, { params: { id }, body: { cents: 49000 } });
    expect((await call(entryRoute.GET, u, { params: { id } })).json.deal.reasons.join(' ')).not.toMatch(/days old/);
  });
});

describe('v0.26 account deletion', () => {
  it('deletes manual entries and their prices', async () => {
    const u = await user();
    const id = await entry(u, { title: 'Rug', price: { cents: 100 } });
    await deleteAccount(u.id, '127.0.0.0/32');
    expect(await query('select 1 from manual_entries where id = $1', [id])).toEqual([]);
    expect(await query('select 1 from manual_prices where entry_id = $1', [id])).toEqual([]);
  });
});

describe('v0.26 wishlist: the owner\'s manual price', () => {
  it('givers see it with the store and date; it is on their shopping list; null clears it', async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(giver.id, g.id);
    const { json: it0 } = await call(itemsRoute.POST, owner, { body: { title: 'Handmade scarf', groupIds: [g.id], manualPrice: { cents: 4500, store: 'Craft fair' } } });
    expect(it0.manualPrice).toMatchObject({ cents: 4500, store: 'Craft fair' });
    const id = it0.id;

    const upd = await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { manualPrice: { cents: 3900 } } });
    expect(upd.json.manualPrice).toMatchObject({ cents: 3900, store: null });
    expect(Date.parse(upd.json.manualPrice.updatedAt)).toBeGreaterThan(Date.now() - 60_000);

    const seen = (await call(itemsRoute.GET, giver, { path: `/api/items?group=${g.id}` })).json.find((i: { id: string }) => i.id === id);
    expect(seen.manualPrice).toMatchObject({ cents: 3900 });
    expect(seen.product).toBeNull();
    expect((await call(grabRoute.POST, giver, { params: { id }, body: { intent: 'solo' } })).status).toBe(201);
    const shop = (await call(grabsRoute.GET, giver, { path: '/api/grabs?mine' })).json.find((x: { item: { id: string } }) => x.item.id === id);
    expect(shop.item.manualPrice).toMatchObject({ cents: 3900 });

    // the owner's view is unchanged by the grab (A1) and the bounds hold
    const own = (await call(itemRoute.GET, owner, { params: { id } })).json;
    expect(own.manualPrice).toMatchObject({ cents: 3900 });
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { manualPrice: { cents: -1 } } })).status).toBe(400);
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { manualPrice: { cents: 1, store: 's'.repeat(101) } } })).status).toBe(400);
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id }, body: { manualPrice: null } })).json.manualPrice).toBeNull();
  });
});
