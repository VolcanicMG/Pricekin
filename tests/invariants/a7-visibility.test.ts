// A7 (v0.8, viewer-relative): a listing is visible to its creator, to people tracking it, and to
// everyone once it is 30 days old. Same predicate on product pages, history and search.
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { api, has, missing, product, user } from '../helpers/api';

afterAll(() => pool.end());

describe('A7 listing visibility', () => {
  it.skipIf(missing('GET /api/products/x'))('a fresh listing someone else created is invisible until tracked or 30 days old', async () => {
    const [creator, viewer] = [await user(), await user()];
    const old = await product({ title: 'QA Visibility Toaster' });
    const fresh = await product({ title: 'QA Visibility Toaster', fresh: true, createdBy: creator });
    // Same product, two listings: point the fresh listing at the established product.
    await query('update listings set product_id = $1 where id = $2', [old.productId, fresh.listingId]);

    const seen = async (as: typeof viewer) => {
      const out: string[] = [];
      for (const p of [`/api/products/${old.productId}`, `/api/products/${old.productId}/history?days=365`, '/api/search?q=visibility%20toaster'])
        if (has('GET', p)) out.push((await api('GET', p, { as })).text);
      return out.join('\n');
    };

    expect(await seen(creator)).toContain(fresh.listingId);
    const before = await seen(viewer);
    expect(before).toContain(old.listingId);
    expect(before).not.toContain(fresh.listingId);

    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [fresh.listingId, viewer.id]);
    expect(await seen(viewer)).toContain(fresh.listingId);

    const third = await user();
    expect(await seen(third)).not.toContain(fresh.listingId);
    await query(`update listings set created_at = now() - interval '31 days' where id = $1`, [fresh.listingId]);
    expect(await seen(third)).toContain(fresh.listingId);
  });

  it.skipIf(missing('GET /api/products/x'))('a product whose only listing is invisible does not leak its current price', async () => {
    const [creator, viewer] = [await user(), await user()];
    const p = await product({ title: 'QA Hidden Price Kettle', cents: 12345, fresh: true, createdBy: creator });
    const r = await api('GET', `/api/products/${p.productId}`, { as: viewer });
    expect(r.text).not.toContain('12345');
    expect(r.text).not.toContain(p.listingId);
  });
});
