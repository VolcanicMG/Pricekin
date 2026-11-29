import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '@/lib/auth/session';
import { pool, query } from '@/lib/db';
import { POST as track } from '@/app/api/track/route';
import { GET as mine } from '@/app/api/listings/route';
import { DELETE as untrack } from '@/app/api/listings/[id]/track/route';
import { MAX_LISTINGS_GLOBAL, MAX_TRACKED_PER_USER } from './caps';
import { ingestDeps } from './deps';
import { BlockedError, GoneError } from './errors';
import type { Extracted } from './adapters/types';

afterAll(() => pool.end());

const ORIGIN = process.env.APP_ORIGIN!;
const real = ingestDeps.extract;
afterEach(() => {
  ingestDeps.extract = real;
});

let n = 0;
async function signedIn(): Promise<{ id: string; cookie: string }> {
  const [u] = await query<{ id: string }>(
    `insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id`,
    [`trk${++n}-${Date.now()}@test`],
  );
  const { token } = await createSession(u!.id);
  return { id: u!.id, cookie: `__Host-pk_session=${token}` };
}

const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'Widget 3000', brand: 'Acme', category: null, gtin: null, model: null, externalId: null,
  priceCents: 1999, listPriceCents: 2999, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});

const post = (cookie: string | undefined, b: unknown, csrf = true) =>
  track(
    new Request('http://x/api/track', {
      method: 'POST',
      headers: { ...(csrf ? { origin: ORIGIN, 'x-pricekin': '1' } : {}), ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(b),
    }),
  );
const del = (cookie: string, id: string, csrf = true) =>
  untrack(new Request('http://x/api/listings/x/track', { method: 'DELETE', headers: { ...(csrf ? { origin: ORIGIN, 'x-pricekin': '1' } : {}), cookie } }), {
    params: Promise.resolve({ id }),
  });
const list = (cookie: string, q = '?mine') => mine(new Request(`http://x/api/listings${q}`, { headers: { cookie } }));

let tag = 0;
beforeEach(() => {
  tag++;
});
const URL1 = () => `https://www.shop${tag}.example.com/p/widget-3000?utm_source=x&tag=keep`;

describe('POST /api/track', () => {
  it('requires CSRF headers and a session', async () => {
    const u = await signedIn();
    expect((await post(u.cookie, { url: URL1() }, false)).status).toBe(403);
    expect((await post(undefined, { url: URL1() })).status).toBe(401);
  });

  it('rejects non-http(s) URLs, credentials and unknown fields', async () => {
    const u = await signedIn();
    for (const bad of ['ftp://x.com/a', 'javascript:alert(1)', 'not a url', 'https://u:p@x.com/a']) {
      const r = await post(u.cookie, { url: bad });
      expect(r.status, bad).toBe(400);
    }
    expect((await post(u.cookie, { url: URL1(), extra: 1 })).status).toBe(400);
  });

  it('tracks, cleans, records a first price point and flags the affiliate tag', async () => {
    ingestDeps.extract = async () => ex();
    const u = await signedIn();
    const r = await post(u.cookie, { url: `https://www.amazon.com/Widget/dp/B0ABC12345?tag=blog-20&th=1` });
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.cleanedAffiliateTag).toBe(true);
    const [l] = await query<{ url: string; retailer: string; had_affiliate_tag: boolean; status: string }>('select url, retailer, had_affiliate_tag, status from listings where id = $1', [b.listingId]);
    expect(l).toEqual({ url: 'https://www.amazon.com/Widget/dp/B0ABC12345?th=1', retailer: 'amazon.com', had_affiliate_tag: true, status: 'ok' });
    const pts = await query('select 1 from price_points where listing_id = $1', [b.listingId]);
    expect(pts).toHaveLength(1);
  });

  it('shares one listing between users and matches by GTIN', async () => {
    ingestDeps.extract = async () => ex({ gtin: `0${String(tag).padStart(12, '0')}`, externalId: `X${tag}` });
    const a = await signedIn();
    const b = await signedIn();
    const r1 = await (await post(a.cookie, { url: URL1() })).json();
    const r2 = await (await post(b.cookie, { url: URL1() })).json();
    expect(r2.listingId).toBe(r1.listingId);
    // different URL, same GTIN at another retailer: same product, new listing
    const r3 = await (await post(b.cookie, { url: `https://other${tag}.example.org/item/1` })).json();
    expect(r3.productId).toBe(r1.productId);
    expect(r3.listingId).not.toBe(r1.listingId);
    // same (retailer, external_id) under a different URL form: reuses the listing
    const r4 = await (await post(a.cookie, { url: `https://www.shop${tag}.example.com/alt/path` })).json();
    expect(r4.listingId).toBe(r1.listingId);
  });

  it('creates a placeholder + error listing when the first fetch fails, blocked when blocked', async () => {
    const u = await signedIn();
    ingestDeps.extract = async () => {
      throw new Error('boom');
    };
    const b = await (await post(u.cookie, { url: `https://shop${tag}.example.com/p/cool-gadget-9` })).json();
    const [l] = await query<{ status: string; fail_count: number; title: string }>(
      'select l.status, l.fail_count, p.title from listings l join products p on p.id = l.product_id where l.id = $1',
      [b.listingId],
    );
    expect(l).toEqual({ status: 'error', fail_count: 1, title: 'cool gadget 9' });
    ingestDeps.extract = async () => {
      throw new BlockedError();
    };
    const b2 = await (await post(u.cookie, { url: `https://shop${tag}.example.com/p/other` })).json();
    expect((await query<{ status: string }>('select status from listings where id = $1', [b2.listingId]))[0]!.status).toBe('blocked');
  });

  it('rejects pages that are gone/unsupported', async () => {
    ingestDeps.extract = async () => {
      throw new GoneError();
    };
    const u = await signedIn();
    expect((await post(u.cookie, { url: URL1() })).status).toBe(400);
  });

  it('enforces the per-user cap (409) but still allows re-tracking an existing one', async () => {
    ingestDeps.extract = async () => ex();
    const u = await signedIn();
    const first = await (await post(u.cookie, { url: URL1() })).json();
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $1, 'bulk.test', 'https://bulk.test/' || g || '-' || $3::text from generate_series(1, $2::int) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $4 from l`,
      [p!.id, MAX_TRACKED_PER_USER - 1, tag, u.id],
    );
    expect((await post(u.cookie, { url: URL1() })).status).toBe(200);
    expect((await post(u.cookie, { url: `https://new${tag}.example.com/x` })).status).toBe(409);
    await query("delete from listings where retailer = 'bulk.test'");
    void first;
  });

  it('enforces the global listing cap (503)', async () => {
    ingestDeps.extract = async () => ex();
    const u = await signedIn();
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query(
      `insert into listings (product_id, retailer, url) select $1, 'cap.test', 'https://cap.test/' || g from generate_series(1, greatest(0, $2::int - (select count(*)::int from listings))) g`,
      [p!.id, MAX_LISTINGS_GLOBAL],
    );
    expect((await post(u.cookie, { url: `https://capped${tag}.example.com/x` })).status).toBe(503);
    await query("delete from listings where retailer = 'cap.test'");
  });
});

describe('GET /api/listings?mine and DELETE /api/listings/:id/track', () => {
  it('lists only my listings; untrack is 204 once, then 404; others untouched', async () => {
    ingestDeps.extract = async () => ex({ externalId: `E${tag}` });
    const a = await signedIn();
    const b = await signedIn();
    const { listingId } = await (await post(a.cookie, { url: URL1() })).json();
    await post(b.cookie, { url: URL1() });

    expect((await list(a.cookie, '')).status).toBe(400);
    const rows = await (await list(a.cookie)).json();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listingId, title: 'Widget 3000', currentCents: 1999, status: 'ok' });
    expect(rows[0].url).toContain('shop');

    expect((await del(a.cookie, listingId, false)).status).toBe(403);
    expect((await del(a.cookie, listingId)).status).toBe(204);
    expect((await del(a.cookie, listingId)).status).toBe(404);
    expect((await del(a.cookie, 'not-a-uuid')).status).toBe(404);
    expect(await (await list(a.cookie)).json()).toHaveLength(0);
    expect(await (await list(b.cookie)).json()).toHaveLength(1);
    // never tracked by this user
    const c = await signedIn();
    expect((await del(c.cookie, listingId)).status).toBe(404);
  });
});
