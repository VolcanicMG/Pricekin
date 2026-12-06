// security I26-1/I26-2: the assembled paths, not the seams in isolation.
//  - A listing check through catalog's real adapter + checkListing + notifyPriceChange → wishlist alerts.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, type Json, ROOT, absent, product, user } from '../helpers/api';

afterAll(() => pool.end());
const lib = (p: string) => join(ROOT, 'src/lib', p);
const CHECK = lib('ingest/check.ts');
const DEPS = lib('ingest/deps.ts');
const ADAPTERS = lib('ingest/adapters/index.ts');
const word = () => `zq${Math.random().toString(36).slice(2, 10)}`;

/** A schema.org Product page the real JSON-LD adapter parses. */
const page = (name: string, price: string) =>
  `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    offers: { '@type': 'Offer', price, priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
  })}</script></head><body>${name}</body></html>`;

describe.skipIf(absent(![CHECK, DEPS, ADAPTERS].every(existsSync)))('I26-1 price alerts through the real listing check', () => {
  type Extract = (u: URL, f: (url: string) => Promise<Response>, s: AbortSignal, currency?: string) => Promise<unknown>;

  /** Runs catalog's checkListing with the real adapter reading a fixture page instead of the network. */
  async function checkWithPage(listingId: string, html: string) {
    const { checkListing } = (await import(CHECK)) as { checkListing: (id: string, s: AbortSignal) => Promise<void> };
    const { ingestDeps } = (await import(DEPS)) as { ingestDeps: { extract: (u: URL, s: AbortSignal) => Promise<unknown> } };
    const { extract } = (await import(ADAPTERS)) as { extract: Extract };
    const real = ingestDeps.extract;
    ingestDeps.extract = (u, s) => extract(u, async () => new Response(html, { headers: { 'content-type': 'text/html' } }), s, 'USD');
    try {
      await checkListing(listingId, new AbortController().signal);
    } finally {
      ingestDeps.extract = real;
    }
  }

  async function watched(o: { fresh: boolean; createdBy?: Actor }) {
    const owner = await user();
    const title = `QA ${word()} Kettle`;
    const p = await product({ title, cents: 10000, fresh: o.fresh, createdBy: o.createdBy });
    await query(`update price_points set observed_at = now() - interval '1 day' where listing_id = $1`, [p.listingId]);
    await query('insert into watches (user_id, product_id, target_price_cents) values ($1, $2, 8000)', [owner.id, p.productId]);
    const drops = () => query<{ payload: Json }>(`select payload from notifications where user_id = $1 and kind = 'price_drop'`, [owner.id]);
    return { owner, title, ...p, drops };
  }

  it('a drop below target on a visible listing gives the watcher exactly one price_drop', async () => {
    const w = await watched({ fresh: false });
    await checkWithPage(w.listingId, page(w.title, '49.99'));
    const pts = await query<{ price_cents: number }>('select price_cents from price_points where listing_id = $1 order by observed_at', [w.listingId]);
    expect(pts.map((p) => p.price_cents)).toEqual([10000, 4999]);
    const d = await w.drops();
    expect(d).toHaveLength(1);
    expect(d[0]!.payload).toMatchObject({ productId: w.productId, listingId: w.listingId, cents: 4999, targetCents: 8000 });

    await checkWithPage(w.listingId, page(w.title, '49.99')); // unchanged price: no new alert
    expect(await w.drops()).toHaveLength(1);
  });

  it('a grabber-created listing under 30 days old never alerts the owner-watcher (W6-1)', async () => {
    const grabber = await user();
    const w = await watched({ fresh: true, createdBy: grabber });
    await checkWithPage(w.listingId, page(w.title, '19.99'));
    expect((await query('select 1 from price_points where listing_id = $1', [w.listingId])).length).toBe(2); // the check did run
    expect(await w.drops()).toEqual([]);
  });
});
