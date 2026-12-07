import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as previewRoute from '@/app/api/listings/preview/route';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import type { LinkPreview } from '@/lib/types';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import type { Extracted } from './adapters/types';
import { MAX_PREVIEWS_PER_USER_DAY } from './caps';
import { BlockedError } from './errors';
import { PREVIEW_JOB, runPreview } from './preview';

afterAll(() => pool.end());
beforeEach(async () => {
  __resetRateLimitsForTests();
  // other files share the DB and may leave preview jobs queued
  await query('delete from jobs where kind = $1', [PREVIEW_JOB]);
});

const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'XREAL 1S', brand: 'XREAL US Shop', category: 'AR Glasses', gtin: null, model: null, externalId: null,
  priceCents: 44900, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});
const ask = (as: TestUser | null, url: unknown) => call(previewRoute.POST, as, { body: { url } });
const read = (as: TestUser, ticket: string) => call(previewRoute.GET, as, { path: `/api/listings/preview?t=${encodeURIComponent(ticket)}` });
const noImages = async () => { throw new Error('no image fetch in this test'); };
/** Runs the queued preview jobs like the worker would, with this page behaviour. */
async function runJobs(extract: () => Promise<Extracted>) {
  const rows = await query<{ payload: { previewId: string } }>('delete from jobs where kind = $1 returning payload', [PREVIEW_JOB]);
  for (const r of rows) await runPreview(r.payload.previewId, new AbortController().signal, { extract, imageFetch: noImages });
  return rows.length;
}
const shop = () => `https://us.shop.preview${Math.random().toString(36).slice(2, 8)}.com/products/xreal-1s`;
const counts = async () => Number((await query<{ n: string }>('select (select count(*) from listings) + (select count(*) from products) as n'))[0]!.n);

describe('v0.30 link preview', () => {
  it('pending until the worker reads the page, then only page fields; never a listing or product', async () => {
    const u = await user();
    const before = await counts();
    const r = await ask(u, `${shop()}?utm_source=x`);
    expect(r.status).toBe(200);
    expect(r.json.store).toMatch(/^preview[a-z0-9]+\.com$/);
    expect((await read(u, r.json.ticket)).json).toEqual({ state: 'pending', store: r.json.store });
    expect(await runJobs(async () => ex())).toBe(1);
    expect((await read(u, r.json.ticket)).json).toEqual({
      state: 'ready', store: r.json.store, title: 'XREAL 1S', imageId: null, imagePending: false, category: 'AR Glasses', priceCents: 44900, inStock: true,
    });
    expect(await counts()).toBe(before);
    expect((await query<{ url: string }>('select url from link_previews where id = $1', [r.json.ticket]))[0]!.url).not.toContain('utm_source');
  });

  it('no oracle: a page the catalog already knows (even a blocked listing someone tracks) answers exactly like an unknown one', async () => {
    const [someone, u] = [await user(), await user()];
    const known = shop();
    // someone else tracks it and the listing is parked blocked, on a product with another title
    const [p] = await query<{ id: string }>("insert into products (title) values ('Somebody else''s title') returning id");
    const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url, status) values ($1, $2, $3, 'blocked') returning id", [p!.id, new URL(known).hostname, known]);
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, someone.id]);
    const unknown = shop();
    const answers: LinkPreview[][] = [];
    for (const url of [known, unknown]) {
      const r = await ask(u, url);
      const seq = [(await read(u, r.json.ticket)).json as LinkPreview];
      await runJobs(async () => ex({ title: 'Page title' }));
      seq.push((await read(u, r.json.ticket)).json as LinkPreview);
      answers.push(seq.map((x) => ({ ...x, store: null })));
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]![1]).toMatchObject({ state: 'ready', title: 'Page title' });
    // and the catalog listing wasn't touched
    expect((await query<{ status: string; product_id: string }>('select status, product_id from listings where id = $1', [l!.id]))[0]).toEqual({ status: 'blocked', product_id: p!.id });
  });

  it('failures resolve to failed with a reason; an unread Amazon link fails at once with no job', async () => {
    const u = await user();
    const r = await ask(u, shop());
    await runJobs(async () => { throw new BlockedError('HTTP 403'); });
    expect((await read(u, r.json.ticket)).json).toMatchObject({ state: 'failed', failReason: 'blocked' });
    const amazon = await ask(u, 'https://www.amazon.com/s?k=xreal');
    expect(await runJobs(async () => ex())).toBe(0);
    expect((await read(u, amazon.json.ticket)).json).toEqual({ state: 'failed', failReason: 'amazon', store: 'amazon.com' });
  });

  it('auth, validation, only the requester, expiry, own daily cap', async () => {
    const [u, other] = [await user(), await user()];
    expect((await ask(null, shop())).status).toBe(401);
    for (const bad of ['not a url', 'ftp://x.com/a', 'http://192.168.1.2/a', 'https://localhost/a', 'https://bit.ly/abc', 42])
      expect([bad, (await ask(u, bad)).status]).toEqual([bad, 400]);
    const r = await ask(u, shop());
    expect((await read(other, r.json.ticket)).status).toBe(404);
    expect((await read(u, 'nope')).status).toBe(404);
    await query("update link_previews set created_at = now() - interval '11 minutes' where id = $1", [r.json.ticket]);
    expect((await read(u, r.json.ticket)).status).toBe(404);
    await query(`insert into link_previews (user_id, url) select $1, 'https://cap.test/' || g from generate_series(1, $2) g`, [u.id, MAX_PREVIEWS_PER_USER_DAY]);
    expect((await ask(u, shop())).status).toBe(409);
  });
});
