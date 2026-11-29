import { afterAll, describe, expect, it } from 'vitest';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as watchesRoute from '@/app/api/watches/route';
import * as watchRoute from '@/app/api/watches/[productId]/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user } from '@/lib/wishlist/testkit';
import { decide, onPriceChange } from './onPriceChange';

afterAll(() => pool.end());

const now = new Date('2026-11-28T12:00:00Z');
const ago = (h: number) => new Date(now.getTime() - h * 3600_000);

describe('decide (hysteresis)', () => {
  const armed = { targetCents: 1000, armed: true, lastAlertAt: null };
  it('alerts once per crossing below target, re-arms only above it', () => {
    expect(decide(armed, { cents: 1100, previousCents: 1200, inStock: true }, now)).toEqual({ alert: false, armed: true });
    expect(decide(armed, { cents: 900, previousCents: 1100, inStock: true }, now)).toEqual({ alert: true, armed: false });
    const fired = { ...armed, armed: false, lastAlertAt: ago(48) };
    expect(decide(fired, { cents: 800, previousCents: 900, inStock: true }, now)).toEqual({ alert: false, armed: false });
    expect(decide(fired, { cents: 1001, previousCents: 800, inStock: true }, now)).toEqual({ alert: false, armed: true });
  });
  it('respects the 24 h cooldown and stock', () => {
    expect(decide({ ...armed, lastAlertAt: ago(23) }, { cents: 900, previousCents: 1100, inStock: true }, now).alert).toBe(false);
    expect(decide(armed, { cents: 900, previousCents: 1100, inStock: false }, now)).toEqual({ alert: false, armed: true });
  });
  it('without a target: ≥10 % drop', () => {
    const w = { targetCents: null, armed: true, lastAlertAt: null };
    expect(decide(w, { cents: 901, previousCents: 1000, inStock: true }, now).alert).toBe(false);
    expect(decide(w, { cents: 900, previousCents: 1000, inStock: true }, now).alert).toBe(true);
    expect(decide(w, { cents: 900, previousCents: null, inStock: true }, now).alert).toBe(false);
  });
});

describe('watches + onPriceChange', () => {
  it('explicit watches alert; grabbers get an implicit watch that is never listed or counted (A7)', async () => {
    const [p] = await query<{ id: string }>(`insert into products (title) values ('Drone') returning id`);
    const productId = p!.id;
    // An established listing (>30 d old) everyone may see.
    const [l] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, created_at) values ($1, 'shop.example', $2, now() - interval '31 days') returning id`,
      [productId, `https://shop.example/${productId}`],
    );
    const watcher = await user();
    const owner = await user();
    const grabber = await user();
    const put = await call(watchRoute.PUT, watcher, { method: 'PUT', params: { productId }, body: { targetPriceCents: 10000 } });
    expect(put.json).toMatchObject({ productId, title: 'Drone', targetPriceCents: 10000, armed: true });
    expect((await call(watchRoute.PUT, watcher, { method: 'PUT', params: { productId: '00000000-0000-4000-8000-000000000000' }, body: { targetPriceCents: 1 } })).status).toBe(404);

    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(grabber.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Drone', groupIds: [g.id] } });
    await query('update items set product_id = $2 where id = $1', [item.id, productId]);
    await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } });

    const change = { productId, productIds: [productId], listingId: l!.id, retailer: 'shop.example', inStock: true, observedAt: new Date() };
    await onPriceChange({ ...change, previousCents: 12000, cents: 9000 });
    const drops = async (u: string) => query(`select payload from notifications where user_id = $1 and kind = 'price_drop'`, [u]);
    expect(await drops(watcher.id)).toHaveLength(1);
    expect(await drops(grabber.id)).toHaveLength(1);
    expect(await drops(owner.id)).toHaveLength(0);

    // Hysteresis + cooldown: no repeats.
    await onPriceChange({ ...change, previousCents: 9000, cents: 8000 });
    expect(await drops(watcher.id)).toHaveLength(1);
    expect(await drops(grabber.id)).toHaveLength(1);

    // The grabber's watch is implicit: not stored, not listed.
    expect((await call(watchesRoute.GET, grabber)).json).toEqual([]);
    expect(await query('select 1 from watches where user_id = $1', [grabber.id])).toHaveLength(0);
    expect((await call(watchesRoute.GET, watcher)).json).toEqual([expect.objectContaining({ productId, armed: false })]);
    expect((await call(watchRoute.DELETE, watcher, { method: 'DELETE', params: { productId } })).status).toBe(204);
  });

  it('A7: a fresh listing another user created never alerts the owner-watcher (or re-arms them)', async () => {
    const owner = await user();
    const grabber = await user();
    const [p] = await query<{ id: string }>(`insert into products (title) values ('Watch') returning id`);
    const productId = p!.id;
    await call(watchRoute.PUT, owner, { method: 'PUT', params: { productId }, body: { targetPriceCents: 10000 } });
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(grabber.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Watch', groupIds: [g.id] } });
    await query('update items set product_id = $2 where id = $1', [item.id, productId]);
    await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } });
    // The grabber goes shopping at another retailer: a brand-new listing they created.
    const [l] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, created_by) values ($1, 'other.example', $2, $3) returning id`,
      [productId, `https://other.example/${productId}`, grabber.id],
    );
    const change = { productId, productIds: [productId], listingId: l!.id, retailer: 'other.example', inStock: true, observedAt: new Date() };
    await onPriceChange({ ...change, previousCents: 12000, cents: 8000 });
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [owner.id])).toHaveLength(0);
    expect((await query<{ armed: boolean; last_alert_at: Date | null }>('select armed, last_alert_at from watches where user_id = $1', [owner.id]))[0]).toEqual({
      armed: true,
      last_alert_at: null,
    });
    // The grabber created it, so their implicit watch may see it.
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [grabber.id])).toHaveLength(1);
    // Once the owner tracks the grabber's listing themselves it's visible to them.
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, owner.id]);
    await onPriceChange({ ...change, previousCents: 8000, cents: 7000 });
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [owner.id])).toHaveLength(1);
    // Grabbers are exempt from the predicate: a drop on the owner's own fresh listing reaches them at once.
    const [ownL] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, created_by) values ($1, 'mine.example', $2, $3) returning id`,
      [productId, `https://mine.example/${productId}`, owner.id],
    );
    await query(`delete from notifications where user_id = $1 and kind = 'price_drop'`, [grabber.id]);
    await onPriceChange({ ...change, listingId: ownL!.id, retailer: 'mine.example', previousCents: 12000, cents: 9000 });
    expect(await query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [grabber.id])).toHaveLength(1);
  });
});

describe('v0.11 merged placeholders', () => {
  it('one event over productIds alerts each user once, explicit and implicit', async () => {
    const [t] = await query<{ id: string }>(`insert into products (title) values ('Target') returning id`);
    const [ph] = await query<{ id: string }>(`insert into products (title) values ('Placeholder') returning id`);
    const [l] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, created_at) values ($1, 'shop.example', $2, now() - interval '31 days') returning id`,
      [t!.id, `https://shop.example/${t!.id}`],
    );
    const both = await user();
    const owner = await user();
    const grabber = await user();
    // Watches on both the target and its placeholder.
    await call(watchRoute.PUT, both, { method: 'PUT', params: { productId: t!.id }, body: { targetPriceCents: 10000 } });
    await call(watchRoute.PUT, both, { method: 'PUT', params: { productId: ph!.id }, body: { targetPriceCents: 10000 } });
    // A grabbed item still pointing at the placeholder.
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(grabber.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Thing', groupIds: [g.id] } });
    await query('update items set product_id = $2 where id = $1', [item.id, ph!.id]);
    await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } });

    await onPriceChange({ productId: t!.id, productIds: [t!.id, ph!.id], listingId: l!.id, retailer: 'shop.example', inStock: true, observedAt: new Date(), previousCents: 12000, cents: 9000 });
    const drops = async (u: string) => query<{ payload: { productId: string } }>(`select payload from notifications where user_id = $1 and kind = 'price_drop'`, [u]);
    expect(await drops(both.id)).toHaveLength(1);
    expect((await drops(grabber.id)).map((n) => n.payload.productId)).toEqual([t!.id]);
    // Both watches recorded the firing, so neither re-fires until the price goes back above target.
    expect(await query(`select 1 from watches where user_id = $1 and armed = false`, [both.id])).toHaveLength(2);
  });
});

describe('upsertWatch (v0.8 seam)', () => {
  it('a saved search creates a missing watch but never overwrites the user’s own', async () => {
    const { upsertWatch } = await import('@/lib/wishlist/watches');
    const u = await user();
    const [p] = await query<{ id: string }>(`insert into products (title) values ('Lens') returning id`);
    const [ss] = await query<{ id: string }>(`insert into saved_searches (user_id, q) values ($1, 'lens') returning id`, [u.id]);
    const searchId = ss!.id;
    await upsertWatch(u.id, p!.id, 5000);
    await upsertWatch(u.id, p!.id, null, searchId);
    expect((await call(watchesRoute.GET, u)).json).toEqual([expect.objectContaining({ productId: p!.id, targetPriceCents: 5000 })]);
    const [q] = await query<{ id: string }>(`insert into products (title) values ('Tripod') returning id`);
    await upsertWatch(u.id, q!.id, null, searchId);
    const list = (await call(watchesRoute.GET, u)).json;
    expect(list.map((w: { productId: string; sourceSearchId: string | null }) => [w.productId, w.sourceSearchId])).toEqual([
      [p!.id, null],
      [q!.id, searchId],
    ]);
    // A user retarget makes the auto-watch their own.
    await upsertWatch(u.id, q!.id, 100);
    expect((await call(watchesRoute.GET, u)).json[1]).toMatchObject({ targetPriceCents: 100, sourceSearchId: null });
    await expect(upsertWatch(u.id, '00000000-0000-4000-8000-000000000000', null)).rejects.toThrow('not_found');
  });
});
