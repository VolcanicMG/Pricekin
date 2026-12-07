import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as previewRoute from '@/app/api/listings/preview/route';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import type { Extracted } from './adapters/types';
import { MAX_NEW_LISTINGS_PER_USER_DAY } from './caps';
import { ingestDeps } from './deps';
import { BlockedError } from './errors';
import { jobs } from './jobs';
import { PREVIEW_JOB } from './preview';

afterAll(() => pool.end());
const real = ingestDeps.extract;
beforeEach(async () => {
  ingestDeps.extract = real;
  __resetRateLimitsForTests();
  // other files share the DB and may leave preview jobs queued
  await query('delete from jobs where kind = $1', [PREVIEW_JOB]);
});

const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'XREAL One S', brand: 'XREAL', category: null, gtin: null, model: null, externalId: null,
  priceCents: 44900, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});
const ask = (as: TestUser | null, url: unknown) => call(previewRoute.POST, as, { body: { url } });
const read = (as: TestUser, ticket: string) => call(previewRoute.GET, as, { path: `/api/listings/preview?t=${encodeURIComponent(ticket)}` });
/** Runs the queued preview jobs like the worker would. */
async function runPreviewJobs() {
  const rows = await query<{ id: string; payload: unknown }>('delete from jobs where kind = $1 returning id, payload', [PREVIEW_JOB]);
  for (const r of rows) await jobs[PREVIEW_JOB]!(r.payload, new AbortController().signal);
  return rows.length;
}
const shop = () => `https://us.shop.preview${Math.random().toString(36).slice(2, 8)}.com/products/xreal-1s`;

describe('v0.30 link preview', () => {
  it('pending until the worker checks it, then the page title, price and store; no tracker is added', async () => {
    const u = await user();
    const url = `${shop()}?utm_source=x`;
    const r = await ask(u, url);
    expect(r.status).toBe(200);
    expect(r.json.store).toMatch(/^preview[a-z0-9]+\.com$/);
    expect((await read(u, r.json.ticket)).json).toEqual({ state: 'pending', store: r.json.store });
    ingestDeps.extract = async () => ex();
    expect(await runPreviewJobs()).toBe(1);
    expect((await read(u, r.json.ticket)).json).toEqual({
      state: 'ready', store: r.json.store, title: 'XREAL One S', imageId: null, imagePending: false, category: null, priceCents: 44900, inStock: true,
    });
    expect(await query('select 1 from listing_trackers where user_id = $1', [u.id])).toEqual([]);
    // the listing is the cleaned URL, so the saved item's tracking joins it instead of fetching again
    expect(await query('select 1 from listings where url = $1 and created_by = $2', [url.split('?')[0], u.id])).toHaveLength(1);
  });

  it('a page that already has data still waits for a fresh check (A7: timing never says someone tracks it)', async () => {
    const [a, b] = [await user(), await user()];
    const url = shop();
    ingestDeps.extract = async () => ex();
    await ask(a, url);
    await runPreviewJobs();
    const r = await ask(b, url);
    expect((await read(b, r.json.ticket)).json.state).toBe('pending');
    await runPreviewJobs();
    expect((await read(b, r.json.ticket)).json.state).toBe('ready');
  });

  it('failures: a blocked page and an Amazon link Pricekin does not read', async () => {
    const u = await user();
    const r = await ask(u, shop());
    ingestDeps.extract = async () => { throw new BlockedError('HTTP 403'); };
    await runPreviewJobs();
    expect((await read(u, r.json.ticket)).json).toMatchObject({ state: 'failed', status: 'error', failReason: 'blocked' });
    const amazon = await ask(u, 'https://www.amazon.com/s?k=xreal');
    expect(await runPreviewJobs()).toBe(0);
    expect((await read(u, amazon.json.ticket)).json).toMatchObject({ state: 'failed', status: 'unsupported', failReason: 'amazon', store: 'amazon.com' });
  });

  it('auth, validation, foreign or tampered tickets, daily cap', async () => {
    const [u, other] = [await user(), await user()];
    expect((await ask(null, shop())).status).toBe(401);
    for (const bad of ['not a url', 'ftp://x.com/a', 'http://192.168.1.2/a', 'https://localhost/a', 'https://bit.ly/abc', 42])
      expect([bad, (await ask(u, bad)).status]).toEqual([bad, 400]);
    const r = await ask(u, shop());
    expect((await read(other, r.json.ticket)).status).toBe(404);
    expect((await read(u, `${r.json.ticket}x`)).status).toBe(404);
    const [id, since, sig] = (r.json.ticket as string).split('.');
    expect((await read(u, `${id}.${Number(since) - 1}.${sig}`)).status).toBe(404);
    await query(
      `insert into listings (product_id, retailer, url, created_by)
       select (select id from products limit 1), 'cap.test', 'https://cap.test/' || g, $1 from generate_series(1, $2) g`,
      [u.id, MAX_NEW_LISTINGS_PER_USER_DAY],
    );
    expect((await ask(u, shop())).status).toBe(409);
  });
});
