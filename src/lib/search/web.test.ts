import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as webRoute from '@/app/api/search/web/route';
import * as storeLinksWebRoute from '@/app/api/items/[id]/store-links/web/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { CheckRefused, type CheckedPage } from '@/lib/ingest/checkUrl';
import type { SearchHit } from '@/lib/ingest/searchMatch';
import { SearchUnavailable } from '@/lib/ingest/searxngSource';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';
import { __resetWebSearchForTests, TROUBLE, userDayLimit, WEB_LIMITS, webDeps, webSearch } from './web';

const real = { ...webDeps };
const env = process.env.SEARXNG_URL;
let sent: string[] = [];
let checked: string[] = [];
let hits: SearchHit[] = [];
let fail: Error | null = null;
let me: TestUser;

const hit = (url: string, title = 'A thing'): SearchHit => ({ url, title, snippets: [] });
const page = (url: string, cents: number): CheckedPage => ({
  url, title: `Checked ${cents}`, priceCents: cents, currency: 'USD', inStock: true, imageUrl: null, retailer: new URL(url).hostname.replace(/^www\./, ''), externalId: null, checkedAt: new Date().toISOString(),
});
const setBudget = (n: number) =>
  query("insert into app_settings (key, value) values ('search_fallback', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify({ source: 'off', searxngDailyBudget: n })]);
const used = async () => (await query<{ queries: number }>("select queries from search_usage where source = 'searxng' and day = (now() at time zone 'UTC')::date"))[0]?.queries ?? 0;

beforeEach(async () => {
  me ??= await user('Web');
  process.env.SEARXNG_URL = 'http://searxng.test:8080';
  sent = [];
  checked = [];
  hits = [];
  fail = null;
  webDeps.source = () => ({ name: 'fake', search: async (q) => { sent.push(q); if (fail) throw fail; return hits; } });
  webDeps.check = async (url) => {
    checked.push(url);
    if (url.includes('broken')) throw new CheckRefused('failed');
    if (url.includes('walled')) throw new CheckRefused('blocked');
    return page(url, 1999);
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
  await pool.end();
});

describe('webSearch pipeline (v0.21)', () => {
  it('verifies up to 6 product pages (v0.22: Amazon /dp/ too, with its history link); blocked stores are skipped; failures stay unverified', async () => {
    hits = [
      hit('https://www.amazon.com/Sony/dp/B09XS7JWHH', 'Sony WH-1000XM5 on Amazon'),
      hit('https://www.target.com/p/sony-wh-1000xm5/-/A-86190000', 'Sony at Target'),
      hit('https://shop-a.example/products/sony-xm5', 'Sony at Shop A'),
      hit('https://shop-b.example/products/broken', 'Broken page'),
      hit('https://shop-c.example/products/walled', 'Walled page'),
      hit('https://www.walmart.com/ip/Sony/1234567890', 'Sony at Walmart'),
      hit('https://www.example.com/reviews/sony', 'A review'),
      hit('https://amzn.to/3abc', 'Short link'),
    ];
    const r = await webSearch('  sony   wh-1000xm5 ', me.id);
    expect(sent).toEqual(['sony wh-1000xm5']);
    expect(checked).toEqual([
      'https://www.amazon.com/Sony/dp/B09XS7JWHH', 'https://shop-a.example/products/sony-xm5', 'https://shop-b.example/products/broken', 'https://shop-c.example/products/walled', 'https://www.walmart.com/ip/Sony/1234567890',
    ]);
    expect(r.trouble).toBeNull();
    expect(r.verified.map((c) => [c.storeUrl, c.priceCents, c.kind])).toEqual([
      ['https://www.amazon.com/Sony/dp/B09XS7JWHH', 1999, 'page'], ['https://shop-a.example/products/sony-xm5', 1999, 'page'], ['https://www.walmart.com/ip/Sony/1234567890', 1999, 'page'],
    ]);
    expect(r.unverified.map((h) => [h.retailer, h.why, h.camelUrl])).toEqual([
      ['target.com', 'blocked', null],
      ['shop-b.example', 'failed', null],
      ['shop-c.example', 'blocked', null],
    ]);
    expect(r.verified[0]!.camelUrl).toBe('https://camelcamelcamel.com/product/B09XS7JWHH');
    expect(await used()).toBe(1);
  });

  it("a store this viewer's listings show as blocked (and none ok) is skipped too", async () => {
    const [p] = await query<{ id: string }>("insert into products (title) values ('x') returning id");
    await query(
      "insert into listings (product_id, retailer, url, status, fail_reason, created_by) values ($1, 'walls.example', $2, 'error', 'blocked', $3)",
      [p!.id, `https://walls.example/products/${randomUUID()}`, me.id],
    );
    hits = [hit('https://walls.example/products/kettle'), hit('https://open.example/products/kettle')];
    const r = await webSearch('kettle', me.id);
    expect(checked).toEqual(['https://open.example/products/kettle']);
    expect(r.unverified.map((h) => [h.retailer, h.why])).toEqual([['walls.example', 'blocked']]);
  });

  it('checks at most 6, three at a time', async () => {
    hits = Array.from({ length: 10 }, (_, i) => hit(`https://s${i}.example/products/x`));
    let live = 0;
    let peak = 0;
    webDeps.check = async (url) => {
      checked.push(url);
      peak = Math.max(peak, ++live);
      await new Promise((r) => setTimeout(r, 10));
      live--;
      return page(url, 500);
    };
    const r = await webSearch('socks', me.id);
    expect(checked).toHaveLength(WEB_LIMITS.checks);
    expect(peak).toBe(WEB_LIMITS.checkConcurrency);
    expect(r.verified).toHaveLength(6);
    expect(r.unverified.map((h) => h.why)).toEqual(['unchecked', 'unchecked', 'unchecked', 'unchecked']);
  });

  it('engine outage and a down service are clear notes, and the query is refunded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fail = new SearchUnavailable();
    expect(await webSearch('lego orchid', me.id)).toEqual({ verified: [], unverified: [], trouble: TROUBLE.engines });
    fail = new Error('searxng: request failed');
    expect(await webSearch('lego orchid', me.id)).toEqual({ verified: [], unverified: [], trouble: TROUBLE.down });
    warn.mockRestore();
    expect(TROUBLE.engines).toMatch(/rate-limiting/);
    expect(await used()).toBe(0);
  });

  it("shares SearXNG's daily budget: over it, no request and a note", async () => {
    await setBudget(1);
    await webSearch('first', me.id);
    expect(await webSearch('second', me.id)).toEqual({ verified: [], unverified: [], trouble: TROUBLE.budget });
    expect(sent).toEqual(['first']);
  });

  it("caps each user's day at 25 % of the budget, at least 20 (429), without touching another user; failed searches don't count", async () => {
    expect([userDayLimit(500), userDayLimit(40), userDayLimit(0)]).toEqual([125, 20, 20]);
    await setBudget(40);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fail = new Error('down');
    await webSearch('refunded', me.id);
    fail = null;
    warn.mockRestore();
    for (let i = 0; i < 20; i++) await webSearch(`q${i}`, me.id);
    await expect(webSearch('one more', me.id)).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    const other = await user('Other');
    await expect(webSearch('fine', other.id)).resolves.toMatchObject({ trouble: null });
    expect(sent).toHaveLength(22);
  });

  it("the wait for a SearXNG slot ends with the request's signal", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    webDeps.source = () => ({ name: 'held', search: async () => { await gate; return []; } });
    const [a, b] = await Promise.all([user('Ha'), user('Hb')]);
    const held = [webSearch('one', a.id), webSearch('two', b.id)];
    await new Promise((r) => setTimeout(r, 20));
    const ac = new AbortController();
    const third = webSearch('three', me.id, ac.signal);
    ac.abort(new Error('client went away'));
    await expect(third).rejects.toThrow('client went away');
    release();
    await Promise.all(held);
    expect(await used()).toBe(2);
  });

  it('L2: a checked page whose JSON-LD offer sells on another store is dropped (editorial/affiliate)', async () => {
    hits = [hit('https://socks-blog.example/products/best-socks'), hit('https://shop-a.example/products/sock')];
    webDeps.check = async (url) => ({ ...page(url, 2500), offerRetailer: url.includes('blog') ? 'amazon.com' : 'shop-a.example' });
    const r = await webSearch('wool socks', me.id);
    expect(r.verified.map((c) => c.storeUrl)).toEqual(['https://shop-a.example/products/sock']);
    expect(r.unverified).toEqual([]);
  });

  it('at most two SearXNG queries in flight at once', async () => {
    let live = 0;
    let peak = 0;
    webDeps.source = () => ({ name: 'slow', search: async () => { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 20)); live--; return []; } });
    const others = await Promise.all([user('A'), user('B'), user('C'), user('D')]);
    await Promise.all(others.map((u) => webSearch('lamp', u.id)));
    expect(peak).toBe(WEB_LIMITS.searxngConcurrency);
  });

  it('404 when SEARXNG_URL is unset in the app, or the admin turned it off; no request', async () => {
    delete process.env.SEARXNG_URL;
    await expect(webSearch('x y', me.id)).rejects.toMatchObject({ status: 404 });
    process.env.SEARXNG_URL = 'http://searxng.test:8080';
    await query("insert into app_settings (key, value) values ('web_search', '{\"enabled\":false}')");
    await expect(webSearch('x y', me.id)).rejects.toMatchObject({ status: 404 });
    expect(sent).toEqual([]);
  });
});

describe('POST /api/search/web', () => {
  it('runs for the caller with their own query; GET is not exported', async () => {
    hits = [hit('https://shop-a.example/products/kindle')];
    const r = await call(webRoute.POST, me, { body: { q: 'kindle paperwhite' } });
    expect(r.status).toBe(200);
    expect(r.json.verified).toHaveLength(1);
    expect(sent).toEqual(['kindle paperwhite']);
    expect('GET' in webRoute).toBe(false);
    expect((await call(webRoute.POST, null, { body: { q: 'x' } })).status).toBe(401);
  });
});

describe('POST /api/items/:id/store-links/web (v0.21)', () => {
  it("owner only (404 otherwise); sends only the item's title; nothing is written until the owner picks", async () => {
    const owner = await user('Owner');
    const giver = await user('Giver');
    const { json: g } = await call((await import('@/app/api/groups/route')).POST, owner, { body: { name: 'Fam' } });
    await joinGroup(giver.id, g.id);
    const { json: item } = await call(itemsRoute.POST, owner, { body: { title: 'Darn Tough hiking socks', groupIds: [g.id] } });
    hits = [hit('https://darntough.example/products/hiker-micro-crew'), hit('https://www.amazon.com/dp/B000SOCKS1')];

    for (const u of [giver, me]) expect((await call(storeLinksWebRoute.POST, u, { params: { id: item.id }, body: {} })).status).toBe(404);
    expect(sent).toEqual([]);

    const r = await call(storeLinksWebRoute.POST, owner, { params: { id: item.id }, body: {} });
    expect(r.status).toBe(200);
    expect(sent).toEqual(['Darn Tough hiking socks']);
    expect(r.json.verified.map((c: { storeUrl: string }) => c.storeUrl)).toEqual(['https://darntough.example/products/hiker-micro-crew', 'https://www.amazon.com/dp/B000SOCKS1']);
    expect(r.json.unverified).toEqual([]);
    expect((await query<{ url: string | null }>('select url from items where id = $1', [item.id]))[0]!.url).toBeNull();
    expect(await query("select 1 from jobs where kind = 'wishlist.track_item' and payload->>'itemId' = $1", [item.id])).toHaveLength(0);

    const pick = r.json.verified[0].storeUrl;
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: item.id }, body: { url: pick } })).status).toBe(200);
    expect((await query<{ url: string | null }>('select url from items where id = $1', [item.id]))[0]!.url).toBe(pick);
  });
});
