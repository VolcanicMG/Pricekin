import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as compareRoute from '@/app/api/products/[id]/compare/route';
import * as trackRoute from '@/app/api/track/route';
import { pool, query } from '@/lib/db';
import { getProductPage } from '@/lib/deals/product';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { MAX_TRACKED_PER_USER } from '@/lib/ingest/caps';
import { fillIdentifiers } from '@/lib/ingest/match';
import { CheckRefused, type CheckedPage } from '@/lib/ingest/checkUrl';
import type { SearchHit } from '@/lib/ingest/searchMatch';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import { compareQueries, compareStores } from './compare';
import { __resetWebSearchForTests, TROUBLE, webDeps } from './web';

const real = { ...webDeps };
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
const used = async () => (await query<{ queries: number }>("select queries from search_usage where source = 'searxng' and day = (now() at time zone 'UTC')::date"))[0]?.queries ?? 0;

/** A product with one listing at `retailer` created by `by` (visible to them), priced `cents`. */
async function product(by: string, o: { title?: string; brand?: string | null; gtin?: string | null; mpn?: string | null; retailer?: string; cents?: number; daysOld?: number } = {}) {
  const [p] = await query<{ id: string }>('insert into products (title, brand, page_gtin, mpn) values ($1, $2, $3, $4) returning id', [o.title ?? 'Sony WH-1000XM5 Wireless Headphones', o.brand === undefined ? 'Sony' : o.brand, o.gtin ?? null, o.mpn ?? null]);
  const retailer = o.retailer ?? `own-${randomUUID().slice(0, 8)}.example`;
  const [l] = await query<{ id: string }>(
    `insert into listings (product_id, retailer, url, created_by, created_at) values ($1, $2, $3, $4, now() - make_interval(days => $5::int)) returning id`,
    [p!.id, retailer, `https://${retailer}/products/${randomUUID()}`, by, o.daysOld ?? 0],
  );
  await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, by]);
  await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - interval '1 hour', $2, true)", [l!.id, o.cents ?? 30_000]);
  made.push(p!.id);
  return { id: p!.id, listingId: l!.id, retailer };
}

beforeEach(async () => {
  me ??= await user('Compare');
  process.env.SEARXNG_URL = 'http://searxng.test:8080';
  sent = [];
  checked = [];
  hits = [];
  pages = {};
  webDeps.source = () => ({ name: 'fake', search: async (q) => { sent.push(q); return hits; } });
  webDeps.check = async (url) => {
    checked.push(url);
    const p = pages[url];
    if (!p) throw new CheckRefused('failed');
    return { url, title: 'Sony WH-1000XM5', priceCents: 27_999, currency: 'USD', inStock: true, imageUrl: null, retailer: host(url), externalId: null, checkedAt: new Date().toISOString(), brand: 'Sony', ...p };
  };
  __resetWebSearchForTests();
  __resetRateLimitsForTests();
  await query("delete from app_settings where key = 'web_search'");
  await query('delete from search_usage');
  await setBudget(500);
});
afterAll(async () => {
  Object.assign(webDeps, real);
  if (env === undefined) delete process.env.SEARXNG_URL;
  else process.env.SEARXNG_URL = env;
  await query("delete from app_settings where key in ('web_search', 'search_fallback')");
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
    const p = await product(me.id, { gtin: '027242923782', mpn: 'WH1000XM5/B', retailer: 'listed.example', cents: 30_000 });
    hits = [
      hit('https://listed.example/products/sony-xm5-other-url'),
      hit('https://exact.example/products/xm5'),
      hit('https://likely.example/products/sony-wh1000xm5'),
      hit('https://possible.example/products/sony-headphones'),
      hit('https://oos.example/products/xm5'),
    ];
    pages = {
      'https://exact.example/products/xm5': { gtin: '0027242923782', priceCents: 28_500 },
      'https://likely.example/products/sony-wh1000xm5': { title: 'Sony WH1000XM5 Black', priceCents: 26_000 },
      'https://possible.example/products/sony-headphones': { title: 'Sony wireless headphones', priceCents: 9_900 },
      'https://oos.example/products/xm5': { gtin: '027242923782', priceCents: 20_000, inStock: false },
    };
    const r = await compareStores(p.id, me.id);
    expect(sent).toEqual(['"027242923782"', 'Sony WH1000XM5/B WH-1000XM5 Wireless Headphones']);
    expect(checked).not.toContain('https://listed.example/products/sony-xm5-other-url');
    expect(r.matches.map((m) => [m.retailer, m.tier, m.cheapest, m.diffCents])).toEqual([
      ['likely.example', 'likely', true, -4_000], ['exact.example', 'exact', false, -1_500], ['oos.example', 'exact', false, -10_000],
    ]);
    expect(r.others.map((m) => [m.retailer, m.tier])).toEqual([['possible.example', 'possible']]);
    expect(r).toMatchObject({ bestCents: 30_000, searched: ['"027242923782"', 'Sony WH1000XM5/B WH-1000XM5 Wireless Headphones'], trouble: null });
  });

  it('with a GTIN, runs the GTIN query then the text query; never more than two, each counted', async () => {
    const p = await product(me.id, { gtin: '027242923782', mpn: 'WH1000XM5/B' });
    hits = [hit('https://a.example/products/xm5')];
    await compareStores(p.id, me.id);
    expect(sent).toEqual(['"027242923782"', 'Sony WH1000XM5/B WH-1000XM5 Wireless Headphones']);
    expect(await used()).toBe(2);
  });

  it('checks at most 6 pages', async () => {
    const p = await product(me.id);
    hits = Array.from({ length: 10 }, (_, i) => hit(`https://s${i}.example/products/x`));
    await compareStores(p.id, me.id);
    expect(checked).toHaveLength(6);
  });

  it("shares the web-search budget: over it, no request and the budget note", async () => {
    const p = await product(me.id);
    await setBudget(1);
    await compareStores(p.id, me.id);
    const r = await compareStores(p.id, me.id);
    expect(r).toMatchObject({ matches: [], others: [], trouble: TROUBLE.budget });
    expect(sent).toHaveLength(1);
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
    pages = { 'https://exact.example/products/xm5': { title: 'Sony WH-1000XM5' } };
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
    pages = { [url]: { title: 'Sony WH1000XM5 Black', priceCents: 26_000, gtin: '027242923782', mpn: 'WH1000XM5/B' } };
    const before = (await query<{ n: string }>('select count(*) n from products'))[0]!.n;
    const r = await attach(me, p.id);
    expect(r.status).toBe(200);
    expect(r.json.productId).toBe(p.id);
    expect((await query<{ n: string }>('select count(*) n from products'))[0]!.n).toBe(before);
    const page = await getProductPage(p.id, me.id);
    const added = page.listings.find((l) => l.retailer === 'likely.example')!;
    expect(added).toMatchObject({ url, currentCents: 26_000, status: 'ok' });
    expect(JSON.stringify(page)).not.toMatch(/compare/i);
    const [a] = await query<{ target: string; meta: Record<string, unknown> }>("select target, meta from audit_log where action = 'user.listing_attach' and actor_id = $1 order by id desc limit 1", [me.id]);
    expect(a).toMatchObject({ target: p.id, meta: { via: 'compare', tier: 'likely', retailer: 'likely.example', created: true } });
    // empty identifiers filled from the checked page, never overwriting
    const [ids] = await query<{ page_gtin: string; mpn: string; brand: string }>('select page_gtin, mpn, brand from products where id = $1', [p.id]);
    expect(ids).toEqual({ page_gtin: '027242923782', mpn: 'WH1000XM5/B', brand: 'Sony' });
  });

  it('A7: a product the viewer cannot see is 404 and nothing is checked or written', async () => {
    const other = await user('Hidden');
    const p = await product(other.id);
    pages = { [url]: {} };
    expect((await attach(me, p.id)).status).toBe(404);
    expect(checked).toEqual([]);
    expect(await query('select 1 from listings where url = $1 and product_id = $2', [url, p.id])).toEqual([]);
  });

  it('re-checks the page server-side: a page that no longer matches (or a possible match) is refused, 409', async () => {
    const p = await product(me.id);
    const u4 = 'https://recheck.example/products/sony-wh1000xm5';
    pages = { [u4]: { title: 'Bose QuietComfort WH1000XM5 case', brand: 'Bose' } };
    const r = await attach(me, p.id, u4);
    expect(r.status).toBe(409);
    expect(checked).toEqual([u4]);
    pages = { [u4]: { title: 'Sony wireless headphones', brand: 'Sony' } };
    expect((await attach(me, p.id, u4)).status).toBe(409);
    pages = {};
    expect((await attach(me, p.id, u4)).status).toBe(409);
    expect(await query('select 1 from listings where product_id = $1', [p.id])).toHaveLength(1);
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
    pages = { [u2]: { title: 'Sony WH1000XM5' } };
    const r = await attach(u, p.id, u2);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('track_limit');
    await query("delete from listings where retailer = 'bulk-cmp.test'");
  });

  it('never merges products: a page already tracked as another product is refused and both stay as they were', async () => {
    const a = await product(me.id);
    const b = await product(me.id, { retailer: 'elsewhere.example' });
    const [bl] = await query<{ url: string }>('select url from listings where product_id = $1', [b.id]);
    pages = { [bl!.url]: { title: 'Sony WH-1000XM5' } };
    const r = await attach(me, a.id, bl!.url);
    expect(r.status).toBe(409);
    expect(await query('select product_id from listings where url = $1', [bl!.url])).toEqual([{ product_id: b.id }]);
    expect(await query('select merged_into from products where id = any($1::uuid[])', [[a.id, b.id]])).toEqual([{ merged_into: null }, { merged_into: null }]);
  });

  it('plain tracking (no productId) is unchanged: no check, a placeholder product', async () => {
    const u3 = `https://plain-${randomUUID().slice(0, 6)}.example/products/thing`;
    const r = await call(trackRoute.POST, me, { body: { url: u3 } });
    expect(r.status).toBe(200);
    expect(checked).toEqual([]);
  });
});

describe('fillIdentifiers', () => {
  it('fills only empty columns, never the trusted gtin, and ignores an invalid GTIN', async () => {
    const [p] = await query<{ id: string }>("insert into products (title, brand) values ('x', 'Keep') returning id");
    await fillIdentifiers(pool, p!.id, { gtin: '673419424029', mpn: 'M-1', brand: 'Other' });
    await fillIdentifiers(pool, p!.id, { gtin: '673419424028', mpn: 'M-2', brand: null });
    expect((await query('select gtin, page_gtin, mpn, brand from products where id = $1', [p!.id]))[0]).toEqual({ gtin: null, page_gtin: '673419424028', mpn: 'M-1', brand: 'Keep' });
  });
});

describe('migration 015', () => {
  it('adds page_gtin (digits, not unique) and mpn (≤120) to products', async () => {
    const sql = readFileSync(new URL('../../../db/migrations/015_product_identifiers.sql', import.meta.url), 'utf8');
    expect(sql).toMatch(/add column page_gtin/);
    await query("insert into products (title, page_gtin) values ('a', '673419424028'), ('b', '673419424028')");
    await expect(query("insert into products (title, page_gtin) values ('c', 'abc')")).rejects.toThrow(/check constraint/);
    await expect(query("insert into products (title, mpn) values ('d', $1)", ['x'.repeat(121)])).rejects.toThrow(/check constraint/);
    await expect(query("insert into products (title, mpn) values ('e', '')")).rejects.toThrow(/check constraint/);
  });
});
