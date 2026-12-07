import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as untrackRoute from '@/app/api/listings/[id]/track/route';
import * as addRoute from '@/app/api/products/[id]/listings/route';
import * as historyRoute from '@/app/api/products/[id]/history/route';
import * as productRoute from '@/app/api/products/[id]/route';
import { onPriceChange } from '@/lib/alerts/onPriceChange';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import type { ProductPage } from '@/lib/types';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import type { Extracted } from './adapters/types';
import { MAX_TRACKED_PER_USER } from './caps';
import { checkListing } from './check';
import { ingestDeps } from './deps';

afterAll(() => pool.end());
const real = ingestDeps.extract;
beforeEach(() => {
  ingestDeps.extract = real;
  __resetRateLimitsForTests();
});
const sig = new AbortController().signal;
const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'Junk', brand: null, category: null, gtin: null, model: null, externalId: null,
  priceCents: 100, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});
const host = () => `store${Math.random().toString(36).slice(2, 8)}.com`;
/** A product with one old, checked listing everyone sees (A7 by age). */
async function product() {
  const [p] = await query<{ id: string }>("insert into products (title, brand, model) values ('XREAL One S', 'XREAL', 'One S') returning id");
  const [l] = await query<{ id: string }>(
    "insert into listings (product_id, retailer, url, created_at, last_checked_at) values ($1, 'us.shop.xreal.com', $2, now() - interval '40 days', now()) returning id",
    [p!.id, `https://us.shop.xreal.com/products/one-s-${Math.random()}`],
  );
  await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - interval '1 day', 44900, true)", [l!.id]);
  return p!.id;
}
const add = (as: TestUser | null, id: string, url: unknown) => call(addRoute.POST, as, { params: { id }, body: { url } });
const page = async (as: TestUser, id: string) => (await call(productRoute.GET, as, { params: { id } })).json as ProductPage;
const history = async (as: TestUser, id: string) => (await call(historyRoute.GET, as, { params: { id }, path: `/api/products/${id}/history?days=365` })).json as { points: { listingId: string }[] };

describe('v0.30 Add another store (per-user links)', () => {
  it("shows on this product for the linker only; the listing and everyone else's page, stats and history are untouched", async () => {
    const [a, b] = [await user(), await user()];
    const pid = await product();
    const before = await page(b, pid);
    const r = await add(a, pid, `https://www.${host()}/p/one-s?utm_source=x`);
    expect(r.status).toBe(200);
    const lid = r.json.listingId as string;
    // tracked like POST /api/track: a listing on its own placeholder product, never on this one
    const [l] = await query<{ product_id: string }>('select product_id from listings where id = $1', [lid]);
    expect(l!.product_id).not.toBe(pid);
    expect(await query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [lid, a.id])).toHaveLength(1);
    expect((await page(a, pid)).listings.find((x) => x.id === lid)).toMatchObject({ status: 'ok', lastCheckedAt: null, addedByYou: true });
    // a junk page: different title, absurd price
    ingestDeps.extract = async () => ex({ title: 'Totally different thing', priceCents: 1 });
    await checkListing(lid, sig);
    expect((await query<{ title: string }>('select title from products where id = $1', [pid]))[0]!.title).toBe('XREAL One S');
    expect((await page(a, pid)).deal.current?.cents).toBe(1);
    expect((await history(a, pid)).points.some((p) => p.listingId === lid)).toBe(true);
    // never published to others, even once old
    await query("update listings set created_at = now() - interval '400 days' where id = $1", [lid]);
    const after = await page(b, pid);
    expect(after.listings.map((x) => x.id)).toEqual(before.listings.map((x) => x.id));
    expect(after.deal.current?.cents).toBe(44900);
    expect((await history(b, pid)).points.some((p) => p.listingId === lid)).toBe(false);
    // Remove: untrack drops the link; the listing itself stays in the catalog
    expect((await call(untrackRoute.DELETE, a, { method: 'DELETE', params: { id: lid } })).status).toBe(204);
    expect((await page(a, pid)).listings.some((x) => x.id === lid)).toBe(false);
    expect(await query('select 1 from listings where id = $1', [lid])).toHaveLength(1);
  });

  it('no oracle: a URL already in the catalog as another product answers exactly like a new one, and is never moved', async () => {
    const [a, b] = [await user(), await user()];
    const pid = await product();
    const other = await product();
    const taken = `https://${host()}/p/elsewhere`;
    const [tl] = await query<{ id: string }>("insert into listings (product_id, retailer, url, status) values ($1, $2, $3, 'blocked') returning id", [other, new URL(taken).hostname, taken]);
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [tl!.id, b.id]);
    const knownR = await add(a, pid, taken);
    const freshR = await add(a, pid, `https://${host()}/p/new`);
    expect([knownR.status, Object.keys(knownR.json)]).toEqual([freshR.status, Object.keys(freshR.json)]);
    expect(knownR.json.listingId).toBe(tl!.id);
    expect((await query<{ product_id: string }>('select product_id from listings where id = $1', [tl!.id]))[0]!.product_id).toBe(other);
    // b's view of either product is unchanged by a's link
    expect((await page(b, pid)).listings.some((x) => x.id === tl!.id)).toBe(false);
  });

  it("someone's link never alerts grabbers or changes their stats", async () => {
    const [a, owner, giver] = [await user(), await user(), await user()];
    const pid = await product();
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(giver.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Glasses', groupIds: [g.id] } });
    await query('update items set product_id = $2 where id = $1', [item.id, pid]);
    await call(grabRoute.POST, giver, { params: { id: item.id }, body: { intent: 'solo' } });
    const statsBefore = (await page(giver, pid)).deal;
    const lid = (await add(a, pid, `https://${host()}/p/junk`)).json.listingId as string;
    ingestDeps.extract = async () => ex({ priceCents: 44900 });
    await checkListing(lid, sig);
    const [{ product_id: lp }] = await query<{ product_id: string }>('select product_id from listings where id = $1', [lid]) as [{ product_id: string }];
    await onPriceChange({ productId: lp, productIds: [lp], listingId: lid, retailer: 'x', previousCents: 44900, cents: 100, inStock: true, observedAt: new Date() });
    expect(await query("select 1 from notifications where user_id = $1 and kind = 'price_drop'", [giver.id])).toEqual([]);
    expect((await page(giver, pid)).deal).toEqual(statsBefore);
  });

  it('auth, validation, unknown product, tracking cap', async () => {
    const a = await user();
    const pid = await product();
    expect((await add(null, pid, `https://${host()}/x`)).status).toBe(401);
    for (const bad of ['nope', 'http://10.0.0.1/x', 'https://bit.ly/x']) expect([bad, (await add(a, pid, bad)).status]).toEqual([bad, 400]);
    expect((await add(a, '00000000-0000-4000-8000-000000000000', `https://${host()}/x`)).status).toBe(404);
    expect((await add(a, 'nope', `https://${host()}/x`)).status).toBe(404);
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $2, 'cap.test', 'https://cap.test/' || $1::text || '/' || g from generate_series(1, $3) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $1::uuid from l`,
      [a.id, pid, MAX_TRACKED_PER_USER],
    );
    const r = await add(a, pid, `https://${host()}/x`);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('track_limit');
  });
});
