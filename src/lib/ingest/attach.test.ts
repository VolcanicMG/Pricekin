import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as untrackRoute from '@/app/api/listings/[id]/track/route';
import * as previewRoute from '@/app/api/listings/preview/route';
import * as addRoute from '@/app/api/products/[id]/listings/route';
import * as productRoute from '@/app/api/products/[id]/route';
import { onPriceChange } from '@/lib/alerts/onPriceChange';
import { pool, query } from '@/lib/db';
import { joinGroup } from '@/lib/wishlist/groups';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import type { ProductPage } from '@/lib/types';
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

describe('v0.30 Add another store', () => {
  it('attaches to this product, visible only to its creator and trackers (never published by age), and cannot reprice or rename it for others', async () => {
    const [a, b] = [await user(), await user()];
    const pid = await product();
    const before = await page(b, pid);
    const r = await add(a, pid, `https://www.${host()}/p/one-s?utm_source=x`);
    expect(r.status).toBe(200);
    const lid = r.json.listingId as string;
    expect(await query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [lid, a.id])).toHaveLength(1);
    const mine = (await page(a, pid)).listings.find((l) => l.id === lid)!;
    expect(mine).toMatchObject({ status: 'ok', lastCheckedAt: null, addedByYou: true });
    // a junk page: different title, absurd price
    ingestDeps.extract = async () => ex({ title: 'Totally different thing', priceCents: 1 });
    await checkListing(lid, sig);
    expect((await query<{ title: string }>('select title from products where id = $1', [pid]))[0]!.title).toBe('XREAL One S');
    expect((await page(a, pid)).deal.current?.cents).toBe(1);
    await query("update listings set created_at = now() - interval '400 days' where id = $1", [lid]);
    const after = await page(b, pid);
    expect(after.listings.map((l) => l.id)).toEqual(before.listings.map((l) => l.id));
    expect(after.deal.current?.cents).toBe(44900);
    // removing it (untrack) deletes the store the user added
    expect((await call(untrackRoute.DELETE, a, { method: 'DELETE', params: { id: lid } })).status).toBe(204);
    expect(await query('select 1 from listings where id = $1', [lid])).toEqual([]);
  });

  it('a link that is already another product is refused, not moved; a free preview listing moves', async () => {
    const [a, b] = [await user(), await user()];
    const pid = await product();
    const other = await product();
    const taken = `https://${host()}/p/elsewhere`;
    const r1 = await add(b, other, taken);
    expect(r1.status).toBe(200);
    const r = await add(a, pid, taken);
    expect(r.status).toBe(409);
    expect(r.json.error.message).toMatch(/different product/);
    expect((await query<{ product_id: string }>('select product_id from listings where id = $1', [r1.json.listingId]))[0]!.product_id).toBe(other);
    // same product again: just tracks it
    expect((await add(a, other, taken)).json.listingId).toBe(r1.json.listingId);
    // an untracked preview listing on its own placeholder can move here
    const free = `https://${host()}/p/preview`;
    expect((await call(previewRoute.POST, a, { body: { url: free } })).status).toBe(200);
    const moved = await add(a, pid, free);
    expect(moved.status).toBe(200);
    expect((await query<{ product_id: string; user_attached: boolean }>('select product_id, user_attached from listings where id = $1', [moved.json.listingId]))[0]).toEqual({ product_id: pid, user_attached: true });
  });

  it("a junk store's price drop doesn't alert grabbers who can't see it", async () => {
    const [a, owner, giver] = [await user(), await user(), await user()];
    const pid = await product();
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(giver.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Glasses', groupIds: [g.id] } });
    await query('update items set product_id = $2 where id = $1', [item.id, pid]);
    await call(grabRoute.POST, giver, { params: { id: item.id }, body: { intent: 'solo' } });
    const lid = (await add(a, pid, `https://${host()}/p/junk`)).json.listingId as string;
    const drop = { productId: pid, productIds: [pid], retailer: 'x', previousCents: 44900, cents: 100, inStock: true, observedAt: new Date() };
    await onPriceChange({ ...drop, listingId: lid });
    expect(await query("select 1 from notifications where user_id = $1 and kind = 'price_drop'", [giver.id])).toEqual([]);
    // the same drop on a listing everyone sees still alerts them (v0.10)
    const [pub] = await query<{ id: string }>("select id from listings where product_id = $1 and not user_attached", [pid]);
    await onPriceChange({ ...drop, listingId: pub!.id });
    expect(await query("select 1 from notifications where user_id = $1 and kind = 'price_drop'", [giver.id])).toHaveLength(1);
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
