import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as compareRoute from '@/app/api/products/[id]/compare/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as itemsRoute from '@/app/api/items/route';
import * as trackRoute from '@/app/api/track/route';
import { onPriceChange } from '@/lib/alerts/onPriceChange';
import { pool, query } from '@/lib/db';
import { getProductPage } from '@/lib/deals/product';
import { getDealStats } from '@/lib/deals/stats';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import type { Extracted } from '@/lib/ingest/adapters/types';
import { MAX_TRACKED_PER_USER } from '@/lib/ingest/caps';
import { checkListing } from '@/lib/ingest/check';
import { CheckRefused, type CheckedPage } from '@/lib/ingest/checkUrl';
import { ingestDeps } from '@/lib/ingest/deps';
import { fillIdentifiers } from '@/lib/ingest/match';
import type { SearchHit } from '@/lib/ingest/searchMatch';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import { compareQueries, compareStores } from './compare';
import { __resetWebSearchForTests, takeUserDay, TROUBLE, userDayLeft, webDeps } from './web';

const real = { ...webDeps };
const realExtract = ingestDeps.extract;
const env = process.env.SEARXNG_URL;
let sent: string[] = [];
let checked: string[] = [];
let hits: SearchHit[] = [];
let pages: Record<string, Partial<CheckedPage>> = {};
let me: TestUser;
const made: string[] = [];

const hit = (url: string): SearchHit => ({ url, title: 'x', snippets: [] });
const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');
const setBudget = (n: number) =>
  query("insert into app_settings (key, value) values ('search_fallback', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify({ source: 'off', searxngDailyBudget: n })]);
const setTrusted = (r: string[]) =>
  query("insert into app_settings (key, value) values ('trusted_retailers', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(r)]);
const used = async () => (await query<{ queries: number }>("select queries from search_usage where source = 'searxng' and day = (now() at time zone 'UTC')::date"))[0]?.queries ?? 0;
const SONY = { brand: 'Sony' };

let gn = 0;
/** A unique valid GTIN-13 (prefix 5: never restricted), so the unique `products.gtin` never collides. */
function freshGtin(): string {
  const base = `5${String(Date.now() % 1e8).padStart(8, '0')}${String(++gn % 1000).padStart(3, '0')}`;
  let sum = 0;
  for (let i = base.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += Number(base[i]) * w;
  return base + String((10 - (sum % 10)) % 10);
}

/** A product with one listing at `retailer` created by `by` (visible to them), priced `cents`. */
async function product(by: string, o: { title?: string; brand?: string | null; trustedGtin?: string; listingGtin?: string; mpn?: string | null; retailer?: string; cents?: number; daysOld?: number } = {}) {
  const [p] = await query<{ id: string }>('insert into products (title, brand, gtin, mpn) values ($1, $2, $3, $4) returning id', [o.title ?? 'Sony WH-1000XM5 Wireless Headphones', o.brand === undefined ? 'Sony' : o.brand, o.trustedGtin ?? null, o.mpn ?? null]);
  const retailer = o.retailer ?? `own-${randomUUID().slice(0, 8)}.example`;
  const [l] = await query<{ id: string }>(
    `insert into listings (product_id, retailer, url, created_by, created_at, page_gtin) values ($1, $2, $3, $4, now() - make_interval(days => $5::int), $6) returning id`,
    [p!.id, retailer, `https://${retailer}/products/${randomUUID()}`, by, o.daysOld ?? 0, o.listingGtin ?? null],
  );
  await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, by]);
  await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - interval '1 hour', $2, true)", [l!.id, o.cents ?? 30_000]);
  made.push(p!.id);
  return { id: p!.id, listingId: l!.id, retailer };
}

/** Another user's listing on `productId` (fresh, so invisible to everyone else). */
async function otherListing(productId: string, by: string, retailer: string) {
  const url = `https://${retailer}/products/${randomUUID()}`;
  const [l] = await query<{ id: string }>('insert into listings (product_id, retailer, url, created_by) values ($1, $2, $3, $4) returning id', [productId, retailer, url, by]);
  await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, by]);
  return { id: l!.id, url };
}

/** An active group item of `owner` on `productId`, grabbed by a fresh member; returns the grabber. */
async function grabbed(owner: TestUser, productId: string): Promise<TestUser> {
  const grabber = await user('Grabber');
  const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
  await joinGroup(grabber.id, g.id);
  const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Headphones', groupIds: [g.id] } });
  await query('update items set product_id = $2 where id = $1', [item.id, productId]);
  expect((await call(grabRoute.POST, grabber, { params: { id: item.id }, body: { intent: 'solo' } })).status).toBeLessThan(300);
  return grabber;
}
const drops = async (u: string) => query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [u]);
const age = (listingId: string) => query("update listings set created_at = now() - interval '31 days' where id = $1", [listingId]);

beforeEach(async () => {
  me ??= await user('Compare');
  process.env.SEARXNG_URL = 'http://searxng.test:8080';
  sent = [];
  checked = [];
  hits = [];
  pages = {};
  webDeps.source = () => ({ name: 'fake', search: async (q) => { sent.push(q); return hits; } });
  // no default brand: each test says what the page claims
  webDeps.check = async (url) => {
    checked.push(url);
    const p = pages[url];
    if (!p) throw new CheckRefused('failed');
    return { url, title: 'A store page', priceCents: 27_999, currency: 'USD', inStock: true, imageUrl: null, retailer: host(url), externalId: null, checkedAt: new Date().toISOString(), ...p };
  };
  ingestDeps.extract = realExtract;
  __resetWebSearchForTests();
  __resetRateLimitsForTests();
  await query("delete from app_settings where key in ('web_search', 'trusted_retailers')");
  await query('delete from search_usage');
  await setBudget(500);
});
afterAll(async () => {
  Object.assign(webDeps, real);
  ingestDeps.extract = realExtract;
  if (env === undefined) delete process.env.SEARXNG_URL;
  else process.env.SEARXNG_URL = env;
  await query("delete from app_settings where key in ('web_search', 'search_fallback', 'trusted_retailers')");
  await query('delete from search_usage');
  // other suites search products by title
  await query("delete from products where id = any($1::uuid[]) or title in ('x', 'a', 'b')", [made]);
  await pool.end();
});

describe('compareQueries', () => {
  it('GTIN in quotes first, then brand + MPN/model + the first title words, repeated words dropped; never more than two', () => {
    expect(compareQueries({ title: 'Sony WH-1000XM5 Wireless Noise Canceling Over-Ear Headphones, Black, 2024 edition', brand: 'Sony', gtin: '027242923782', mpn: 'WH1000XM5/B', model: null }))
      .toEqual(['"027242923782"', 'Sony WH1000XM5/B WH-1000XM5 Wireless Noise Canceling Over-Ear Headphones Black']);
    expect(compareQueries({ title: 'LEGO "Ideas" 21371', brand: 'LEGO', gtin: '673419424029', mpn: null, model: null })).toEqual(['LEGO Ideas 21371']);
  });
});

describe('compareStores pipeline (v0.23)', () => {
  it('excludes stores this product already lists, checks the rest and tiers them; cheapest in-stock match highlighted, diff vs best', async () => {
    const p = await product(me.id, { listingGtin: '027242923782', mpn: 'WH1000XM5/B', retailer: 'listed.example', cents: 30_000 });
    hits = [
      hit('https://listed.example/products/sony-xm5-other-url'),
      hit('https://exact.example/products/xm5'),
      hit('https://likely.example/products/sony-wh1000xm5'),
      hit('https://possible.example/products/sony-headphones'),
      hit('https://oos.example/products/xm5'),
    ];
    pages = {
      'https://exact.example/products/xm5': { gtin: '0027242923782', priceCents: 28_500 },
      'https://likely.example/products/sony-wh1000xm5': { ...SONY, title: 'Sony WH1000XM5 Black', priceCents: 26_000 },
      'https://possible.example/products/sony-headphones': { ...SONY, title: 'Sony wireless headphones', priceCents: 9_900 },
      'https://oos.example/products/xm5': { gtin: '027242923782', priceCents: 20_000, inStock: false },
    };
    const r = await compareStores(p.id, me.id);
    expect(sent).toEqual(['"027242923782"', 'Sony WH1000XM5/B WH-1000XM5 Wireless Headphones']);
    expect(checked).not.toContain('https://listed.example/products/sony-xm5-other-url');
    expect(r.matches.map((m) => [m.retailer, m.tier, m.cheapest, m.diffCents])).toEqual([
      ['likely.example', 'likely', true, -4_000], ['exact.example', 'exact', false, -1_500], ['oos.example', 'exact', false, -10_000],
    ]);
    expect(r.others.map((m) => [m.retailer, m.tier])).toEqual([['possible.example', 'possible']]);
    expect(r).toMatchObject({ bestCents: 30_000, trouble: null });
    expect(await used()).toBe(2);
  });

  it("another user's invisible listing doesn't exclude its store (A7), and its page GTIN is never used", async () => {
    const other = await user('Other');
    const p = await product(me.id);
    const o = await otherListing(p.id, other.id, 'hidden.example');
    await query("update listings set page_gtin = '673419424028' where id = $1", [o.id]);
    hits = [hit('https://hidden.example/products/xm5-black')];
    await compareStores(p.id, me.id);
    expect(checked).toEqual(['https://hidden.example/products/xm5-black']);
    expect(sent).toEqual(['Sony WH-1000XM5 Wireless Headphones']);
  });

  it('checks at most 6 pages', async () => {
    const p = await product(me.id);
    hits = Array.from({ length: 10 }, (_, i) => hit(`https://s${i}.example/products/x`));
    await compareStores(p.id, me.id);
    expect(checked).toHaveLength(6);
  });

  it('shares the web-search budget: over it, no request and the budget note', async () => {
    const p = await product(me.id);
    await setBudget(1);
    await compareStores(p.id, me.id);
    const r = await compareStores(p.id, me.id);
    expect(r).toMatchObject({ matches: [], others: [], trouble: TROUBLE.budget });
    expect(sent).toHaveLength(1);
  });

  it("the user's daily share: none left is 429 before any query; one left runs only the first query, with a note", async () => {
    const p = await product(me.id, { listingGtin: '027242923782' });
    await setBudget(40);
    for (let i = 0; i < 20; i++) takeUserDay(me.id, 40);
    await expect(compareStores(p.id, me.id)).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    expect(sent).toEqual([]);
    __resetWebSearchForTests();
    for (let i = 0; i < 19; i++) takeUserDay(me.id, 40);
    hits = [hit('https://exact.example/products/xm5')];
    pages = { 'https://exact.example/products/xm5': { gtin: '027242923782' } };
    const r = await compareStores(p.id, me.id);
    expect(sent).toEqual(['"027242923782"']);
    expect(r.trouble).toBe(TROUBLE.share);
    expect(r.matches.map((m) => m.tier)).toEqual(['exact']);
  });

  it('a product the viewer cannot see (only a fresh listing by someone else) is 404, before any query', async () => {
    const other = await user('Other');
    const p = await product(other.id);
    await expect(compareStores(p.id, me.id)).rejects.toMatchObject({ status: 404 });
    expect(sent).toEqual([]);
  });

  it('route: POST only (GET is not exported), 404 when web search is off', async () => {
    expect(Object.keys(compareRoute)).toEqual(['POST']);
    const p = await product(me.id);
    hits = [hit('https://exact.example/products/xm5')];
    pages = { 'https://exact.example/products/xm5': { ...SONY, title: 'Sony WH-1000XM5' } };
    const ok = await call(compareRoute.POST, me, { body: {}, params: { id: p.id } });
    expect(ok.status).toBe(200);
    expect(ok.json.matches[0]).toMatchObject({ retailer: 'exact.example', tier: 'likely' });
    await query("insert into app_settings (key, value) values ('web_search', '{\"enabled\": false}')");
    expect((await call(compareRoute.POST, me, { body: {}, params: { id: p.id } })).status).toBe(404);
    expect((await call(compareRoute.POST, me, { body: {}, params: { id: 'not-a-uuid' } })).status).toBe(404);
  });
});

describe('Add this store (POST /api/track with productId)', () => {
  const url = 'https://likely.example/products/sony-wh1000xm5';
  const attach = (as: TestUser, productId: string, u = url) => call(trackRoute.POST, as, { body: { url: u, productId } });

  it("attaches a matching page to THIS product: tracked, priced at once, on the product page, audited 'via compare'", async () => {
    const p = await product(me.id);
    pages = { [url]: { ...SONY, title: 'Sony WH1000XM5 Black', priceCents: 26_000, gtin: '027242923782', mpn: 'WH1000XM5/B' } };
    const before = (await query<{ n: string }>('select count(*) n from products'))[0]!.n;
    const left = userDayLeft(me.id, 500);
    const r = await attach(me, p.id);
    expect(r.status).toBe(200);
    expect(r.json.productId).toBe(p.id);
    expect(userDayLeft(me.id, 500)).toBe(left - 1);
    expect((await query<{ n: string }>('select count(*) n from products'))[0]!.n).toBe(before);
    const page = await getProductPage(p.id, me.id);
    const added = page.listings.find((l) => l.retailer === 'likely.example')!;
    expect(added).toMatchObject({ url, currentCents: 26_000, status: 'ok' });
    expect(JSON.stringify(page)).not.toMatch(/compare/i);
    expect(await query('select origin, page_gtin from listings where url = $1', [url])).toEqual([{ origin: 'attach', page_gtin: '027242923782' }]);
    const [a] = await query<{ target: string; meta: Record<string, unknown> }>("select target, meta from audit_log where action = 'user.listing_attach' and actor_id = $1 order by id desc limit 1", [me.id]);
    expect(a).toMatchObject({ target: p.id, meta: { via: 'compare', tier: 'likely', retailer: 'likely.example', created: true } });
  });

  it("M1: an attach never fills the product's identifiers (cross-user)", async () => {
    const owner = await user('Owner');
    const p = await product(owner.id, { brand: null, daysOld: 40 });
    const u = 'https://fill.example/products/sony-wh1000xm5';
    pages = { [u]: { ...SONY, title: 'Sony WH-1000XM5 Headphones', mpn: 'WH1000XM5/B', gtin: '027242923782' } };
    expect((await attach(me, p.id, u)).status).toBe(200);
    expect((await query('select gtin, brand, mpn from products where id = $1', [p.id]))[0]).toEqual({ gtin: null, brand: null, mpn: null });
  });

  it('A7: a product the viewer cannot see is 404 and nothing is checked or written', async () => {
    const other = await user('Hidden');
    const p = await product(other.id);
    pages = { [url]: SONY };
    expect((await attach(me, p.id)).status).toBe(404);
    expect(checked).toEqual([]);
    expect(await query('select 1 from listings where url = $1 and product_id = $2', [url, p.id])).toEqual([]);
  });

  it('404 when web search is off; nothing checked', async () => {
    const p = await product(me.id);
    await query("insert into app_settings (key, value) values ('web_search', '{\"enabled\": false}')");
    expect((await attach(me, p.id, 'https://off.example/products/sony-wh1000xm5')).status).toBe(404);
    expect(checked).toEqual([]);
  });

  it('re-checks the page server-side: a mismatch, a possible match, an unreadable page or an offer on another store is refused, 409', async () => {
    const p = await product(me.id);
    const u4 = 'https://recheck.example/products/sony-wh1000xm5';
    const refused = async (pg: Partial<CheckedPage> | null) => {
      pages = pg ? { [u4]: pg } : {};
      expect((await attach(me, p.id, u4)).status).toBe(409);
    };
    await refused({ title: 'Bose QuietComfort WH1000XM5 case', brand: 'Bose' });
    await refused({ ...SONY, title: 'Sony wireless headphones' });
    await refused(null);
    await refused({ ...SONY, title: 'Sony WH-1000XM5', offerRetailer: 'amazon.com' });
    expect(checked).toEqual([u4, u4, u4, u4]);
    expect(await query('select 1 from listings where product_id = $1', [p.id])).toHaveLength(1);
  });

  it('M4: a store the viewer already sees on this product is 409', async () => {
    const p = await product(me.id, { retailer: 'mine.example' });
    const u = 'https://mine.example/products/sony-wh1000xm5-other';
    pages = { [u]: { ...SONY, title: 'Sony WH-1000XM5' } };
    expect((await attach(me, p.id, u)).status).toBe(409);
  });

  it("joins an existing listing on this product that the viewer couldn't see yet (adds the tracker, no new listing)", async () => {
    const other = await user('Early');
    const p = await product(me.id);
    const o = await otherListing(p.id, other.id, 'shared.example');
    pages = { [o.url]: { ...SONY, title: 'Sony WH-1000XM5' } };
    const r = await attach(me, p.id, o.url);
    expect(r.status).toBe(200);
    expect(r.json.listingId).toBe(o.id);
    expect(await query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [o.id, me.id])).toHaveLength(1);
    expect(await query('select 1 from listings where url = $1', [o.url])).toHaveLength(1);
  });

  it('the per-user tracking cap applies: 409 track_limit', async () => {
    const u = await user('Capped');
    const p = await product(u.id);
    await query(
      `with l as (insert into listings (product_id, retailer, url) select $1, 'bulk-cmp.test', 'https://bulk-cmp.test/' || g || '-' || $3::text from generate_series(1, $2::int) g returning id)
       insert into listing_trackers (listing_id, user_id) select id, $4 from l`,
      [p.id, MAX_TRACKED_PER_USER - 1, randomUUID(), u.id],
    );
    const u2 = 'https://capped.example/products/sony-wh1000xm5';
    pages = { [u2]: { ...SONY, title: 'Sony WH1000XM5' } };
    const r = await attach(u, p.id, u2);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('track_limit');
    await query("delete from listings where retailer = 'bulk-cmp.test'");
  });

  it('never merges products: a page already tracked as another product is refused and both stay as they were', async () => {
    const a = await product(me.id);
    const b = await product(me.id, { retailer: 'elsewhere.example' });
    const [bl] = await query<{ url: string }>('select url from listings where product_id = $1', [b.id]);
    pages = { [bl!.url]: { ...SONY, title: 'Sony WH-1000XM5' } };
    const r = await attach(me, a.id, bl!.url);
    expect(r.status).toBe(409);
    expect(await query('select product_id from listings where url = $1', [bl!.url])).toEqual([{ product_id: b.id }]);
    expect(await query('select merged_into from products where id = any($1::uuid[])', [[a.id, b.id]])).toEqual([{ merged_into: null }, { merged_into: null }]);
  });

  it('plain tracking (no productId) is unchanged: no check, a placeholder product, origin track', async () => {
    const u3 = `https://plain-${randomUUID().slice(0, 6)}.example/products/thing`;
    const r = await call(trackRoute.POST, me, { body: { url: u3 } });
    expect(r.status).toBe(200);
    expect(checked).toEqual([]);
    expect(await query('select origin from listings where url = $1', [u3])).toEqual([{ origin: 'track' }]);
  });
});

describe('H1: an attached listing stays private to its trackers', () => {
  /** Owner A's product (published 40-day-old listing at $300) and attacker B's attached hostile page at $10. */
  async function hostile(o: { trustedGtin?: string; pageGtin?: string } = {}) {
    const owner = await user('Victim');
    const attacker = await user('Attacker');
    const p = await product(owner.id, { daysOld: 40, trustedGtin: o.trustedGtin });
    const u = `https://evil-${randomUUID().slice(0, 6)}.example/products/sony-wh1000xm5`;
    pages = { [u]: { ...SONY, title: 'Sony WH-1000XM5 BUY HERE', priceCents: 1_000, gtin: o.pageGtin } };
    const r = await attach(attacker, p.id, u);
    expect(r.status).toBe(200);
    return { owner, attacker, p, listingId: r.json.listingId as string, retailer: host(u) };
  }
  const attach = (as: TestUser, productId: string, u: string) => call(trackRoute.POST, as, { body: { url: u, productId } });
  const seen = async (productId: string, viewer: string, retailer: string) => (await getProductPage(productId, viewer)).listings.some((l) => l.retailer === retailer);

  it('never visible, priced or alerting for anyone else, even after 30 days', async () => {
    const h = await hostile();
    const grabber = await grabbed(h.owner, h.p.id);
    for (const pass of ['fresh', 'aged']) {
      if (pass === 'aged') await age(h.listingId);
      expect(await seen(h.p.id, h.owner.id, h.retailer), pass).toBe(false);
      expect(await seen(h.p.id, grabber.id, h.retailer), pass).toBe(false);
      expect((await getDealStats(h.p.id, h.owner.id)).current?.cents, pass).toBe(30_000);
      expect(await seen(h.p.id, h.attacker.id, h.retailer), pass).toBe(true);
    }
    await onPriceChange({ productId: h.p.id, productIds: [h.p.id], listingId: h.listingId, retailer: h.retailer, inStock: true, observedAt: new Date(), previousCents: 1_000, cents: 500 });
    expect(await drops(grabber.id)).toHaveLength(0);
  });

  it('publishes after 30 days (and alerts grabbers) when the retailer is admin-trusted', async () => {
    const h = await hostile();
    const grabber = await grabbed(h.owner, h.p.id);
    await setTrusted([h.retailer]);
    await age(h.listingId);
    expect(await seen(h.p.id, h.owner.id, h.retailer)).toBe(true);
    await onPriceChange({ productId: h.p.id, productIds: [h.p.id], listingId: h.listingId, retailer: h.retailer, inStock: true, observedAt: new Date(), previousCents: 1_000, cents: 500 });
    expect(await drops(grabber.id)).toHaveLength(1);
  });

  it("a page GTIN equal to the product's trusted gtin publishes nothing (it is copyable from the product page)", async () => {
    const g = freshGtin();
    const h = await hostile({ trustedGtin: g, pageGtin: g });
    const grabber = await grabbed(h.owner, h.p.id);
    await age(h.listingId);
    expect(await query('select page_gtin from listings where id = $1', [h.listingId])).toEqual([{ page_gtin: g }]);
    expect(await seen(h.p.id, h.owner.id, h.retailer)).toBe(false);
    await onPriceChange({ productId: h.p.id, productIds: [h.p.id], listingId: h.listingId, retailer: h.retailer, inStock: true, observedAt: new Date(), previousCents: 1_000, cents: 500 });
    expect(await drops(grabber.id)).toHaveLength(0);
  });
});

describe('identifiers from page checks (M1)', () => {
  const ex = (o: Partial<Extracted> = {}): Extracted => ({
    title: 'Sony WH-1000XM5', brand: 'Sony', category: null, gtin: '027242923782', model: null, mpn: 'WH1000XM5/B', externalId: null,
    priceCents: 29_900, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
  });

  it("a later check of an untrusted store never fills the product; it records its own page GTIN on the listing", async () => {
    const p = await product(me.id, { brand: null });
    const o = await otherListing(p.id, me.id, 'second.example');
    ingestDeps.extract = async () => ex();
    await checkListing(o.id, new AbortController().signal, { notify: async () => {} });
    expect((await query('select brand, mpn from products where id = $1', [p.id]))[0]).toEqual({ brand: null, mpn: null });
    expect((await query('select page_gtin from listings where id = $1', [o.id]))[0]).toEqual({ page_gtin: '027242923782' });
    await setTrusted(['second.example']);
    await query("update listings set next_check_at = now() where id = $1", [o.id]);
    await checkListing(o.id, new AbortController().signal, { notify: async () => {} });
    expect((await query('select brand, mpn from products where id = $1', [p.id]))[0]).toEqual({ brand: 'Sony', mpn: 'WH1000XM5/B' });
  });

  it('fillIdentifiers fills only empty columns and never the trusted gtin', async () => {
    const [p] = await query<{ id: string }>("insert into products (title, brand) values ('x', 'Keep') returning id");
    await fillIdentifiers(pool, p!.id, { mpn: 'M-1', brand: 'Other' });
    await fillIdentifiers(pool, p!.id, { mpn: 'M-2', brand: null });
    expect((await query('select gtin, mpn, brand from products where id = $1', [p!.id]))[0]).toEqual({ gtin: null, mpn: 'M-1', brand: 'Keep' });
  });
});

describe('migration 015', () => {
  it('adds products.mpn (1-120), listings.page_gtin (digits, not unique) and listings.origin (track|attach, default track)', async () => {
    const sql = readFileSync(new URL('../../../db/migrations/015_product_identifiers.sql', import.meta.url), 'utf8');
    expect(sql).toMatch(/add column origin/);
    const [pr] = await query<{ id: string }>("insert into products (title) values ('a') returning id");
    await query("insert into listings (product_id, retailer, url, page_gtin) values ($1, 'm15.test', 'https://m15.test/1', '673419424028'), ($1, 'm15.test', 'https://m15.test/2', '673419424028')", [pr!.id]);
    expect(await query("select distinct origin from listings where retailer = 'm15.test'")).toEqual([{ origin: 'track' }]);
    await expect(query("insert into listings (product_id, retailer, url, page_gtin) values ($1, 'm15.test', 'https://m15.test/3', 'abc')", [pr!.id])).rejects.toThrow(/check constraint/);
    await expect(query("insert into listings (product_id, retailer, url, origin) values ($1, 'm15.test', 'https://m15.test/4', 'merge')", [pr!.id])).rejects.toThrow(/check constraint/);
    await expect(query("insert into products (title, mpn) values ('b', $1)", ['x'.repeat(121)])).rejects.toThrow(/check constraint/);
    await expect(query("insert into products (title, mpn) values ('b', '')")).rejects.toThrow(/check constraint/);
    made.push(pr!.id);
  });
});
