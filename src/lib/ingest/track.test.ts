import { readFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createSession } from '@/lib/auth/session';
import { pool, query } from '@/lib/db';
import { POST as track } from '@/app/api/track/route';
import { GET as mine } from '@/app/api/listings/route';
import { DELETE as untrack } from '@/app/api/listings/[id]/track/route';
import { MAX_LISTINGS_GLOBAL, MAX_NEW_LISTINGS_PER_USER_DAY, MAX_TRACKED_PER_USER } from './caps';
import { ingestDeps } from './deps';

afterAll(() => pool.end());

const ORIGIN = process.env.APP_ORIGIN!;
const real = ingestDeps.extract;
let fetches = 0;
ingestDeps.extract = async () => {
  fetches++;
  throw new Error('trackUrl must never fetch');
};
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
const counts = async () => (await query<{ l: string; p: string }>('select (select count(*) from listings) l, (select count(*) from products) p'))[0]!;
const U = () => `https://www.shop${++n}.example.com/p/widget-3000`;

describe('POST /api/track', () => {
  it('requires CSRF headers and a session', async () => {
    const u = await signedIn();
    expect((await post(u.cookie, { url: U() }, false)).status).toBe(403);
    expect((await post(undefined, { url: U() })).status).toBe(401);
  });

  it('rejects non-http(s) URLs, credentials and unknown fields', async () => {
    const u = await signedIn();
    for (const bad of ['ftp://x.com/a', 'javascript:alert(1)', 'not a url', 'https://u:p@x.com/a']) {
      expect((await post(u.cookie, { url: bad })).status, bad).toBe(400);
    }
    expect((await post(u.cookie, { url: U(), extra: 1 })).status).toBe(400);
  });

  it('C1-4: rejects IP literals, odd ports and single-label hosts with no rows written', async () => {
    const u = await signedIn();
    const before = await counts();
    for (const bad of [
      'http://127.0.0.1/a', 'http://[::1]/a', 'https://10.0.0.5/a', 'http://2130706433/a', 'http://0x7f.1/a', 'https://8.8.8.8/a',
      'https://shop.example.com:8080/a', 'https://shop.example.com:22/a',
      'http://intranet/a', 'http://localhost/a', 'https://localhost./a', 'https://printer.local/a', 'https://svc.internal/a',
    ]) {
      expect((await post(u.cookie, { url: bad })).status, bad).toBe(400);
    }
    expect(await counts()).toEqual(before);
    expect(fetches).toBe(0);
    expect((await post(u.cookie, { url: 'https://shop.example.com:443/ok' })).status).toBe(200);
  });

  it('R1 v0.15: GET /api/listings?mine shows no store URL until a successful check, and none once gone', async () => {
    const u = await signedIn();
    const url = U();
    const { listingId } = await (await post(u.cookie, { url })).json();
    const urlOf = async () => ((await (await list(u.cookie)).json()) as { listingId: string; url: string | null }[]).find((r) => r.listingId === listingId)!.url;
    expect(await urlOf()).toBeNull(); // never checked
    await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), 1000, true)', [listingId]);
    expect(await urlOf()).toBe(url);
    await query("update listings set status = 'gone' where id = $1", [listingId]);
    expect(await urlOf()).toBeNull();
  });

  it('audit NIT: an explicit non-default port (https:80, http:443) writes no row', async () => {
    const u = await signedIn();
    const before = await counts();
    for (const bad of ['https://shop.example.com:80/a', 'http://shop.example.com:443/a']) {
      expect((await post(u.cookie, { url: bad })).status, bad).toBe(400);
    }
    expect(await counts()).toEqual(before);
  });

  it('R1: shortener/redirector links are refused up front with a helpful message, no row written', async () => {
    const u = await signedIn();
    const before = await counts();
    for (const bad of [
      'https://amzn.to/3AbCdEf', 'https://a.co/d/xyz', 'https://bit.ly/3xyz', 'https://t.co/abc', 'https://tinyurl.com/abc', 'https://goo.gl/abc',
      'https://ow.ly/abc', 'https://buff.ly/abc', 'https://rebrand.ly/abc',
      'https://www.google.com/url?q=https://www.amazon.com/dp/B000?tag=evil-20',
      'https://go.skimresources.com/?id=1X1&url=https%3A%2F%2Fwww.bestbuy.com%2Fsite%2Fx',
      'https://prf.hn/click/camref:1/destination:https%3A%2F%2Fwww.apple.com%2Fshop%2Fx',
      'https://click.linksynergy.com/deeplink?id=abc',
      'https://rover.ebay.com/rover/1/711-53200-19255-0/1?mpre=https%3A%2F%2Fwww.ebay.com%2Fitm%2F1&campid=5',
    ]) {
      const r = await post(u.cookie, { url: bad });
      expect(r.status, bad).toBe(400);
      expect((await r.json()).error.message, bad).toMatch(/paste the store's own link/);
    }
    expect(await counts()).toEqual(before);
    // a redirector whose destination is in the URL is still unwrapped and tracked (R1 cleaning)
    const ok = await post(u.cookie, { url: `https://click.linksynergy.com/deeplink?murl=${encodeURIComponent(U())}` });
    expect(ok.status).toBe(200);
  });

  it('C2-3: tracks without fetching; the listing is pending (ok, no price points, due now)', async () => {
    const u = await signedIn();
    const r = await post(u.cookie, { url: `https://shop.example.com/products/Widget-B0ABC?utm_source=blog&th=1` });
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.cleanedAffiliateTag).toBe(true);
    expect(fetches).toBe(0);
    const [l] = await query<{ url: string; retailer: string; had_affiliate_tag: boolean; status: string; due: boolean }>(
      'select url, retailer, had_affiliate_tag, status, next_check_at <= now() as due from listings where id = $1',
      [b.listingId],
    );
    expect(l).toEqual({ url: 'https://shop.example.com/products/Widget-B0ABC?th=1', retailer: 'shop.example.com', had_affiliate_tag: true, status: 'ok', due: true });
    expect(await query('select 1 from price_points where listing_id = $1', [b.listingId])).toHaveLength(0);
    expect((await query<{ title: string }>('select title from products where id = $1', [b.productId]))[0]!.title).toBe('Widget B0ABC');
  });

  it('v0.22: an Amazon /dp/ page is tracked like any page (R1: tag stripped, due now, keyed by ASIN); other Amazon stores stay unsupported', async () => {
    const u = await signedIn();
    const v = await signedIn();
    const asin = `B0${String(n).padStart(3, '0')}AMZN1`.slice(0, 10);
    const r = await post(u.cookie, { url: `https://www.amazon.com/Some-Thing/dp/${asin}?psc=1&tag=blog-20&ref_=x` });
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.cleanedAffiliateTag).toBe(true);
    expect(fetches).toBe(0);
    const sel = "select url, status, external_id, fail_reason, next_check_at = 'infinity' as never from listings where id = $1";
    const [l] = await query<{ url: string; status: string; external_id: string; never: boolean }>(sel, [b.listingId]);
    expect(l).toEqual({ url: `https://www.amazon.com/Some-Thing/dp/${asin}?psc=1`, status: 'ok', external_id: asin, fail_reason: null, never: false });
    // another paste of the same ASIN (different slug) joins that listing
    const r2 = await (await post(v.cookie, { url: `https://amazon.com/dp/${asin}` })).json();
    expect(r2.listingId).toBe(b.listingId);
    const jp = await (await post(u.cookie, { url: `https://www.amazon.co.jp/dp/${asin}?tag=x-22` })).json();
    const [j] = await query<{ url: string; status: string; never: boolean }>(sel, [jp.listingId]);
    expect(j).toMatchObject({ url: `https://www.amazon.co.jp/dp/${asin}`, status: 'unsupported', fail_reason: 'amazon', never: true });
  });

  it('migration 012 backfills the ASIN on existing Amazon listings (one per ASIN), parks them, and a new paste joins', async () => {
    const u = await signedIn();
    const asin = `B0MG${String(n).padStart(6, '0')}`;
    const [p] = await query<{ id: string }>("insert into products (title) values ('amz old') returning id");
    const ids = [];
    for (const path of [`/Old-Slug/dp/${asin}?th=1`, `/gp/aw/d/${asin}`]) {
      const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url, status, fail_count, created_by) values ($1, 'amazon.com', $2, 'error', 1, $3) returning id", [p!.id, `https://www.amazon.com${path}`, u.id]);
      ids.push(l!.id);
    }
    // the migration's data statements, re-run against these rows (the schema part already ran at setup)
    const sql = readFileSync(new URL('../../../db/migrations/012_listing_unsupported.sql', import.meta.url), 'utf8');
    for (const stmt of sql.split(';').map((x) => x.replace(/^\s*--.*$/gm, '').trim()).filter((x) => /^(with|update)\b/.test(x))) await query(stmt);
    const rows = await query<{ external_id: string | null; status: string }>('select external_id, status from listings where id = any($1::uuid[]) order by id', [ids]);
    expect(rows.map((r) => r.status)).toEqual(['unsupported', 'unsupported']);
    expect(rows.filter((r) => r.external_id === asin)).toHaveLength(1);
    const joined = await (await post(u.cookie, { url: `https://www.amazon.com/New-Slug/dp/${asin}` })).json();
    expect(ids).toContain(joined.listingId);
  });

  it('migration 014 revives 012-parked Amazon /dp/ listings of the instance currency (path only); others stay parked', async () => {
    const u = await signedIn();
    const [p] = await query<{ id: string }>("insert into products (title) values ('amz parked') returning id");
    const park = async (retailer: string, path: string, reason: string | null = 'amazon') => (await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, status, fail_count, too_large_count, fail_reason, next_check_at, created_by)
       values ($1, $2, $3, 'unsupported', 2, 1, $4, 'infinity', $5) returning id`,
      [p!.id, retailer, `https://www.${retailer}${path}`, reason, u.id],
    ))[0]!.id;
    const k = String(n).padStart(6, '0');
    const sql = readFileSync(new URL('../../../db/migrations/014_amazon_product_pages.sql', import.meta.url), 'utf8');
    const run014 = async () => {
      for (const stmt of sql.split(';').map((x) => x.replace(/^\s*--.*$/gm, '').trim()).filter((x) => /^update\b/.test(x))) await query(stmt);
    };
    const state = async (ids: string[]) => Object.fromEntries((await query<{ id: string; status: string; fail_count: number; too_large_count: number; fail_reason: string | null; due: boolean }>(
      'select id, status, fail_count, too_large_count, fail_reason, next_check_at <= now() as due from listings where id = any($1::uuid[])', [ids],
    )).map((r) => [r.id, r]));

    const dp = await park('amazon.com', `/Ray-Ban-Meta/dp/B0RB${k}?th=1`);
    const gp = await park('amazon.com', `/gp/product/B0GP${k}`);
    const query1 = await park('amazon.com', `/s?k=x&ref=/dp/B0QQ${k}`);
    const uk = await park('amazon.co.uk', `/dp/B0UK${k}`);
    const de = await park('amazon.de', `/dp/B0DE${k}`);
    const jp = await park('amazon.co.jp', `/dp/B0JP${k}`);
    const big = await park('shop-big.test', '/p/huge', 'too_large');
    await run014();
    let by = await state([dp, gp, query1, uk, de, jp, big]);
    for (const id of [dp, gp]) expect(by[id]).toMatchObject({ status: 'ok', fail_count: 0, too_large_count: 0, fail_reason: null, due: true });
    for (const id of [query1, uk, de, jp]) expect(by[id]).toMatchObject({ status: 'unsupported', fail_reason: 'amazon', due: false });
    expect(by[big]).toMatchObject({ status: 'unsupported', fail_reason: 'too_large', due: false });

    // an EUR instance revives the EUR stores instead
    await query("insert into app_settings (key, value) values ('currency', '\"eur\"') on conflict (key) do update set value = excluded.value");
    try {
      await run014();
      by = await state([uk, de]);
      expect(by[de]).toMatchObject({ status: 'ok', due: true });
      expect(by[uk]).toMatchObject({ status: 'unsupported' });
    } finally {
      await query("delete from app_settings where key = 'currency'");
    }
  });

  it('C1-2: a later paster\'s tagged URL does not flag an existing clean listing', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const clean = U();
    const r1 = await (await post(a.cookie, { url: clean })).json();
    const r2 = await (await post(b.cookie, { url: `${clean}?utm_source=x&irclickid=abc` })).json();
    expect(r2.listingId).toBe(r1.listingId);
    expect(r2.cleanedAffiliateTag).toBe(true);
    expect((await query<{ t: boolean }>('select had_affiliate_tag t from listings where id = $1', [r1.listingId]))[0]!.t).toBe(false);
  });

  it('C1-5: malformed percent escapes do not 500', async () => {
    const u = await signedIn();
    const r = await post(u.cookie, { url: 'https://x.example/%E0%A4%A' });
    expect(r.status).toBe(200);
  });

  it('shares one listing between users', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const url = U();
    const r1 = await (await post(a.cookie, { url })).json();
    const r2 = await (await post(b.cookie, { url })).json();
    expect(r2.listingId).toBe(r1.listingId);
    expect(r2.productId).toBe(r1.productId);
  });

  it('enforces the per-user cap (409) but still allows re-tracking an existing one', async () => {
    const u = await signedIn();
    const url = U();
    await post(u.cookie, { url });
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $1, 'bulk.test', 'https://bulk.test/' || g || '-' || $3::text from generate_series(1, $2::int) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $4 from l`,
      [p!.id, MAX_TRACKED_PER_USER - 1, n, u.id],
    );
    expect((await post(u.cookie, { url })).status).toBe(200);
    const over = await post(u.cookie, { url: U() });
    expect(over.status).toBe(409);
    expect((await over.json()).error).toEqual({ code: 'track_limit', message: `You're tracking ${MAX_TRACKED_PER_USER} items, the limit. Untrack one to add more.` });
    await query("delete from listings where retailer = 'bulk.test'");
  });

  /** Fills the table with `k` bulk listings, optionally tracked by `by`. */
  async function bulk(k: number, tag: string, by?: string) {
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $1, $2, 'https://' || $2 || '/' || g from generate_series(1, $3::int) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $4 from l where $4::uuid is not null`,
      [p!.id, tag, k, by ?? null],
    );
  }
  const clearBulk = (tag: string) => query('delete from listings where retailer = $1', [tag]);
  const globalTracked = async () => Number((await query<{ n: string }>('select count(*) n from listings l where exists (select 1 from listing_trackers t where t.listing_id = l.id)'))[0]!.n);

  it('enforces the global cap on TRACKED listings (503)', async () => {
    const u = await signedIn();
    const filler = await signedIn();
    await bulk(Math.max(0, MAX_LISTINGS_GLOBAL - (await globalTracked())), 'cap.test', filler.id);
    expect((await post(u.cookie, { url: U() })).status).toBe(503);
    await clearBulk('cap.test');
  });

  it('R-2a: untracked listings do not count toward the global cap', async () => {
    const u = await signedIn();
    await bulk(MAX_LISTINGS_GLOBAL + 10, 'orphan.test');
    expect((await post(u.cookie, { url: U() })).status).toBe(200);
    await clearBulk('orphan.test');
  });

  it('R-2b: a per-user daily cap on created listings stops track/untrack churn', async () => {
    const u = await signedIn();
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query("insert into listings (product_id, retailer, url, created_by) select $1, 'churn.test', 'https://churn.test/' || g, $2 from generate_series(1, $3::int) g", [p!.id, u.id, MAX_NEW_LISTINGS_PER_USER_DAY]);
    expect((await post(u.cookie, { url: U() })).status).toBe(409);
    // tracking an already-existing listing is not "creating"
    const other = await signedIn();
    const url = U();
    await post(other.cookie, { url });
    expect((await post(u.cookie, { url })).status).toBe(200);
    await clearBulk('churn.test');
  });

  it('R-2c: concurrent tracks cannot overshoot the global cap', async () => {
    const filler = await signedIn();
    const us = await Promise.all([signedIn(), signedIn(), signedIn()]);
    await bulk(MAX_LISTINGS_GLOBAL - 1 - (await globalTracked()), 'race.test', filler.id);
    const rs = await Promise.all(us.map((u) => post(u.cookie, { url: U() })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 503, 503]);
    await clearBulk('race.test');
  });

  it('L-4: parallel tracks at the per-user edge admit exactly one', async () => {
    const u = await signedIn();
    await bulk(MAX_TRACKED_PER_USER - 1, 'useredge.test', u.id);
    const rs = await Promise.all([post(u.cookie, { url: U() }), post(u.cookie, { url: U() }), post(u.cookie, { url: U() })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await query<{ n: string }>('select count(*) n from listing_trackers where user_id = $1', [u.id]))[0]!.n).toBe(String(MAX_TRACKED_PER_USER));
    await clearBulk('useredge.test');
  });

  it('R-6: two users tracking the same new URL concurrently both succeed on one listing', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const url = U();
    const [ra, rb] = await Promise.all([post(a.cookie, { url }), post(b.cookie, { url })]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    const ia = await ra.json();
    const ib = await rb.json();
    expect(ia.listingId).toBe(ib.listingId);
    expect(await query("select 1 from listings where url = $1", [url])).toHaveLength(1);
    expect(await query('select 1 from listing_trackers where listing_id = $1', [ia.listingId])).toHaveLength(2);
    expect(await query('select 1 from products where id = $1', [ia.productId])).toHaveLength(1);
  });
});

describe('GET /api/listings?mine and DELETE /api/listings/:id/track', () => {
  it('lists only my listings; untrack is 204 once, then 404; others untouched', async () => {
    const a = await signedIn();
    const b = await signedIn();
    const url = U();
    const { listingId } = await (await post(a.cookie, { url })).json();
    await post(b.cookie, { url });

    expect((await list(a.cookie, '')).status).toBe(400);
    const rows = await (await list(a.cookie)).json();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listingId, currentCents: null, status: 'ok' });
    expect(rows[0].url).toBeNull(); // R1 v0.15: never checked yet, so no store link

    expect((await del(a.cookie, listingId, false)).status).toBe(403);
    expect((await del(a.cookie, listingId)).status).toBe(204);
    expect((await del(a.cookie, listingId)).status).toBe(404);
    expect((await del(a.cookie, 'not-a-uuid')).status).toBe(404);
    expect(await (await list(a.cookie)).json()).toHaveLength(0);
    expect(await (await list(b.cookie)).json()).toHaveLength(1);
    const c = await signedIn();
    expect((await del(c.cookie, listingId)).status).toBe(404);
  });
});
