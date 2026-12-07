import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as itemsRoute from '@/app/api/items/route';
import { pool, query } from '@/lib/db';
import { checkListing } from '@/lib/ingest/check';
import { ingestDeps } from '@/lib/ingest/deps';
import { BlockedError } from '@/lib/ingest/errors';
import { priceCheckOf } from './items';
import { jobs } from './jobs';
import { call, drainJobs, user } from './testkit';

afterAll(() => pool.end());
const real = ingestDeps.extract;
beforeEach(() => {
  ingestDeps.extract = real;
});
const sig = new AbortController().signal;

describe('v0.30 priceCheck (wishlist "Getting the price…")', () => {
  it('maps the owner row', () => {
    const none = { check_status: null, check_reason: null, check_retailer: null };
    expect(priceCheckOf({ price_check: null, ...none })).toBeNull();
    expect(priceCheckOf({ price_check: 'pending', ...none })).toEqual({ state: 'pending' });
    expect(priceCheckOf({ price_check: 'failed', check_status: 'blocked', check_reason: 'blocked', check_retailer: 'shop.test' }))
      .toEqual({ state: 'failed', status: 'blocked', failReason: 'blocked', retailer: 'shop.test' });
  });

  it('pending from save through the first check; then the price, or the failure', async () => {
    const owner = await user();
    const mine = async (id: string) => ((await call(itemsRoute.GET, owner, { path: '/api/items?owner=me' })).json as { id: string; priceCheck: unknown; product: { cents: number | null } | null }[]).find((i) => i.id === id)!;
    const add = async (title: string) => {
      const url = `https://shop${Math.random().toString(36).slice(2, 8)}.test/products/${title}`;
      return (await call(itemsRoute.POST, owner, { path: '/api/items', body: { title, url, groupIds: [] } })).json as { id: string };
    };
    const ok = await add('lamp');
    const bad = await add('chair');
    const plain = (await call(itemsRoute.POST, owner, { path: '/api/items', body: { title: 'No link', groupIds: [] } })).json as { id: string };
    expect((await mine(ok.id)).priceCheck).toEqual({ state: 'pending' }); // track job queued
    expect((await mine(plain.id)).priceCheck).toBeNull();
    await drainJobs('wishlist.track_item', jobs['wishlist.track_item']!);
    expect((await mine(ok.id)).priceCheck).toEqual({ state: 'pending' }); // linked, not checked yet
    const listingOf = async (id: string) => (await query<{ id: string }>('select l.id from listings l join items i on i.product_id = l.product_id and i.url = l.url where i.id = $1', [id]))[0]!.id;
    ingestDeps.extract = async () => ({ title: 'Lamp', brand: null, category: null, gtin: null, model: null, externalId: null, priceCents: 4500, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null });
    await checkListing(await listingOf(ok.id), sig);
    ingestDeps.extract = async () => { throw new BlockedError('HTTP 403'); };
    await checkListing(await listingOf(bad.id), sig);
    const done = await mine(ok.id);
    expect(done.priceCheck).toBeNull();
    expect(done.product?.cents).toBe(4500);
    expect((await mine(bad.id)).priceCheck).toMatchObject({ state: 'failed', status: 'error', failReason: 'blocked' });
  });
});
