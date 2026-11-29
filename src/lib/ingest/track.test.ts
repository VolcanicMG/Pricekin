import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createSession } from '@/lib/auth/session';
import { pool, query } from '@/lib/db';
import { POST as track } from '@/app/api/track/route';
import { GET as mine } from '@/app/api/listings/route';
import { DELETE as untrack } from '@/app/api/listings/[id]/track/route';
import { MAX_LISTINGS_GLOBAL, MAX_TRACKED_PER_USER } from './caps';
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

  it('C2-3: tracks without fetching; the listing is pending (ok, no price points, due now)', async () => {
    const u = await signedIn();
    const r = await post(u.cookie, { url: `https://www.amazon.com/Widget/dp/B0ABC12345?tag=blog-20&th=1` });
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.cleanedAffiliateTag).toBe(true);
    expect(fetches).toBe(0);
    const [l] = await query<{ url: string; retailer: string; had_affiliate_tag: boolean; status: string; due: boolean }>(
      'select url, retailer, had_affiliate_tag, status, next_check_at <= now() as due from listings where id = $1',
      [b.listingId],
    );
    expect(l).toEqual({ url: 'https://www.amazon.com/Widget/dp/B0ABC12345?th=1', retailer: 'amazon.com', had_affiliate_tag: true, status: 'ok', due: true });
    expect(await query('select 1 from price_points where listing_id = $1', [b.listingId])).toHaveLength(0);
    expect((await query<{ title: string }>('select title from products where id = $1', [b.productId]))[0]!.title).toBe('B0ABC12345');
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
    expect((await post(u.cookie, { url: U() })).status).toBe(409);
    await query("delete from listings where retailer = 'bulk.test'");
  });

  it('enforces the global listing cap (503)', async () => {
    const u = await signedIn();
    const [p] = await query<{ id: string }>("insert into products (title) values ('bulk') returning id");
    await query(
      `insert into listings (product_id, retailer, url) select $1, 'cap.test', 'https://cap.test/' || g from generate_series(1, greatest(0, $2::int - (select count(*)::int from listings))) g`,
      [p!.id, MAX_LISTINGS_GLOBAL],
    );
    expect((await post(u.cookie, { url: U() })).status).toBe(503);
    await query("delete from listings where retailer = 'cap.test'");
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
    expect(rows[0].url).toContain('shop');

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
