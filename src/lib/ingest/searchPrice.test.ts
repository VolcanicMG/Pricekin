import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteSecret, setSecret } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import { getProductPage } from '@/lib/deals/product';
import { getDealStats } from '@/lib/deals/stats';
import type { PriceChange } from '@/lib/types';
import { braveDeps } from './braveSource';
import { checkListing } from './check';
import { ingestDeps } from './deps';
import type { SearchHit } from './searchMatch';
import { backgroundBudget, dailyBudget, runSearchPrices, searchSchedule, searchConfig, searchDeps, searchFallbackOn } from './searchPrice';

const KEY = 'brave-test-key-DO-NOT-LEAK-7f3a';
const sig = new AbortController().signal;
const real = { source: searchDeps.source, sleep: searchDeps.sleep, extract: ingestDeps.extract, brave: braveDeps.fetch };
let queries: string[] = [];
let reply: (q: string) => SearchHit[] = () => [];
let health: () => Promise<void> = async () => undefined;
let n = 0;
let user = '';
const made: { id: string; productId: string }[] = [];

async function mkUser(): Promise<string> {
  const [u] = await query<{ id: string }>(
    "insert into users (email, display_name, password_hash, role, status) values ($1, 'S', 'x', 'admin', 'active') returning id",
    [`sp${++n}.${Date.now()}@example.test`],
  );
  return u!.id;
}
async function listing(url: string, o: { status?: string; reason?: string | null; title?: string; ext?: string | null; checkedDaysAgo?: number; changedDaysAgo?: number } = {}) {
  const [p] = await query<{ id: string }>('insert into products (title) values ($1) returning id', [o.title ?? 'Sony WH-1000XM6 Headphones']);
  const retailer = new URL(url).hostname.replace(/^www\./, '');
  const [l] = await query<{ id: string }>(
    `insert into listings (product_id, retailer, url, status, fail_reason, external_id, created_by, next_check_at, search_checked_at, search_changed_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'infinity', now() - $8::float8 * interval '1 day', now() - $9::float8 * interval '1 day') returning id`,
    [p!.id, retailer, url, o.status ?? 'blocked', o.reason ?? null, o.ext ?? null, user, o.checkedDaysAgo ?? null, o.changedDaysAgo ?? null],
  );
  await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, user]);
  made.push({ id: l!.id, productId: p!.id });
  return { id: l!.id, productId: p!.id };
}
const setCfg = (cfg: Record<string, unknown>) =>
  query("insert into app_settings (key, value) values ('search_fallback', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(cfg)]);
const hit = (url: string, title: string, snippet = ''): SearchHit => ({ url, title, snippets: snippet ? [snippet] : [] });
const points = (id: string) => query<{ price_cents: number; source: string }>('select price_cents, source from price_points where listing_id = $1 order by observed_at', [id]);

beforeEach(async () => {
  user ||= await mkUser();
  queries = [];
  reply = () => [];
  health = async () => undefined;
  searchDeps.source = async () => ({ name: 'fake', search: async (q) => { queries.push(q); return reply(q); }, health: () => health() });
  searchDeps.sleep = async () => undefined;
  ingestDeps.extract = async () => { throw new Error('page fetch must not happen'); };
  // only each test's own listings are due
  await query("update listings set search_checked_at = now() where search_checked_at is null or search_checked_at < now() - interval '12 hours'");
  await query('delete from search_usage');
  await query('delete from search_health');
  await setCfg({ source: 'searxng', searxngDailyBudget: 500 });
});
afterAll(async () => {
  Object.assign(searchDeps, { source: real.source, sleep: real.sleep });
  ingestDeps.extract = real.extract;
  braveDeps.fetch = real.brave;
  // leave the shared test DB as we found it (later suites search products; a stored key would arm the real worker)
  const ids = made.map((m) => m.id);
  await query('delete from price_points where listing_id = any($1::uuid[])', [ids]);
  await query('delete from listing_trackers where listing_id = any($1::uuid[])', [ids]);
  await query('delete from items where product_id = any($1::uuid[])', [made.map((m) => m.productId)]);
  await query('delete from watches where product_id = any($1::uuid[])', [made.map((m) => m.productId)]);
  await query('delete from listings where id = any($1::uuid[])', [ids]);
  await query('delete from products where id = any($1::uuid[])', [made.map((m) => m.productId)]);
  await query("delete from app_settings where key = 'search_fallback'");
  await deleteSecret('brave_key', user).catch(() => undefined);
  await pool.end();
});

describe('dailyBudget (even spread of a monthly cap)', () => {
  const at = (iso: string) => new Date(iso);
  it('divides what is left by the days left, today included, rounded up', () => {
    expect(dailyBudget(900, 0, at('2026-12-01T10:00:00Z'))).toBe(30); // 900 / 31 = 29.03 -> 30
    expect(dailyBudget(900, 600, at('2026-12-22T10:00:00Z'))).toBe(30); // 300 / 10
    expect(dailyBudget(1000, 0, at('2026-02-01T00:00:00Z'))).toBe(36); // 1000 / 28 = 35.7
  });
  it('unspent days roll forward; a spent cap gives 0', () => {
    expect(dailyBudget(900, 0, at('2026-12-31T12:00:00Z'))).toBe(900);
    expect(dailyBudget(900, 900, at('2026-12-15T00:00:00Z'))).toBe(0);
    expect(dailyBudget(900, 950, at('2026-12-15T00:00:00Z'))).toBe(0);
    expect(dailyBudget(0, 0, at('2026-12-15T00:00:00Z'))).toBe(0);
  });
});

describe('runSearchPrices (v0.20, source-agnostic)', () => {
  it('match: stores a search point, keeps the page status, notifies; once a day', async () => {
    const l = await listing('https://www.walmart.com/ip/Sony/123456789', { reason: 'blocked' });
    reply = () => [
      hit('https://www.walmart.com/ip/Sony-Other/999999999', 'Other $1.00'),
      hit('https://www.walmart.com/ip/sony-wh/123456789?from=search', 'Sony WH-1000XM6 - Walmart.com', 'Was $449.00 Now $379.00'),
    ];
    const seen: PriceChange[] = [];
    await runSearchPrices(sig, { notify: async (e) => void seen.push(e) });
    expect(queries).toEqual(['site:walmart.com "Sony WH-1000XM6 Headphones"']);
    expect(await points(l.id)).toEqual([{ price_cents: 37_900, source: 'search' }]);
    expect((await query<{ status: string }>('select status from listings where id = $1', [l.id]))[0]!.status).toBe('blocked');
    expect(seen.map((e) => [e.listingId, e.cents])).toEqual([[l.id, 37_900]]);
    await runSearchPrices(sig);
    expect(queries).toHaveLength(1);
  });

  it('search points feed deal stats (viaSearch) but never vouch for the store link (R1)', async () => {
    const l = await listing('https://www.target.com/p/x/-/A-87654321', { status: 'error', reason: 'no_product' });
    reply = () => [hit('https://www.target.com/p/x/-/A-87654321', 'Anker 737 : Target', '$89.99 at Target')];
    await runSearchPrices(sig);
    const d = await getDealStats(l.productId, user);
    expect(d.current).toMatchObject({ cents: 8999, viaSearch: true });
    expect(d.reasons.some((r) => /search results/.test(r))).toBe(true);
    const page = await getProductPage(l.productId, user);
    expect(page.listings[0]).toMatchObject({ url: null, viaSearch: true, failReason: 'no_product', currentCents: 8999 });
    expect(page.searchFallback).toBe(true);
  });

  it('no match / lookalike host / wrong id: no price point', async () => {
    const l = await listing('https://www.walmart.com/ip/Sony/666666666');
    reply = () => [hit('https://walmart.com.evil.example/ip/Sony/666666666', '$1.00'), hit('https://www.walmart.com/ip/Sony/666666660', '$2.00')];
    await runSearchPrices(sig);
    expect(queries).toHaveLength(1);
    expect(await points(l.id)).toEqual([]);
  });

  it('Amazon: gets a search price, is never page-fetched (by search or by checkListing)', async () => {
    const l = await listing('https://www.amazon.com/dp/B0DXYZ1234', { status: 'unsupported', reason: 'amazon', title: 'B0DXYZ1234', ext: 'B0DXYZ1234' });
    reply = () => [hit('https://www.amazon.com/Sony-WH-1000XM6/dp/B0DXYZ1234?tag=x-20', 'Amazon.com: Sony WH-1000XM6', 'Price: $398.00')];
    const extract = vi.fn(async () => { throw new Error('page fetch must not happen'); });
    ingestDeps.extract = extract;
    await runSearchPrices(sig);
    expect(queries).toEqual(['site:amazon.com B0DXYZ1234']);
    expect(await points(l.id)).toEqual([{ price_cents: 39_800, source: 'search' }]);
    await query("update listings set status = 'ok' where id = $1", [l.id]);
    await checkListing(l.id, sig);
    expect(extract).not.toHaveBeenCalled();
    expect((await query<{ status: string }>('select status from listings where id = $1', [l.id]))[0]!.status).toBe('unsupported');
  });

  it('priority: urgent listings first (occasion ≤30 days, target price, recent change), then oldest last search; cold ones wait 4 days on Brave', async () => {
    await setSecret('brave_key', KEY, user);
    await setCfg({ source: 'brave', monthlyCap: 100_000 });
    const t = (s: string) => `https://shop-prio.test/p/${s}`;
    const coldNew = await listing(t('cold-new'), { title: 'Cold never searched' });
    const watched = await listing(t('watched'), { title: 'Hot watched target', checkedDaysAgo: 2 });
    const occasion = await listing(t('occasion'), { title: 'Hot occasion soon' });
    await listing(t('cold-recent'), { title: 'Cold searched 2 days ago', checkedDaysAgo: 2 });
    await listing(t('changed'), { title: 'Hot price changed', checkedDaysAgo: 1.5, changedDaysAgo: 3 });
    await listing(t('cold-old'), { title: 'Cold searched 5 days ago', checkedDaysAgo: 5 });
    await listing(t('far-occasion'), { title: 'Cold far occasion', checkedDaysAgo: 2 });
    await query('insert into watches (user_id, product_id, target_price_cents) values ($1, $2, 5000)', [user, watched.productId]);
    const occ = async (days: number) => (await query<{ id: string }>("insert into occasions (owner_id, name, on_date) values ($1, 'B-day', current_date + $2::int) returning id", [user, days]))[0]!.id;
    await query("insert into items (owner_id, product_id, title, url, occasion_id) values ($1, $2, 'gift', $3, $4)", [user, occasion.productId, t('occasion'), await occ(10)]);
    const far = made.at(-1)!;
    await query("insert into items (owner_id, product_id, title, url, occasion_id) values ($1, $2, 'gift', $3, $4)", [user, far.productId, t('far-occasion'), await occ(60)]);
    await runSearchPrices(sig);
    expect(queries.map((q) => /"(.*)"/.exec(q)![1])).toEqual([
      'Hot occasion soon', 'Hot watched target', 'Hot price changed', 'Cold never searched', 'Cold searched 5 days ago',
    ]);
    expect(coldNew).toBeTruthy();
  });

  it('v0.21: the background keeps 80 % of SearXNG\'s day (interactive web search gets the rest); Brave keeps its share', () => {
    expect(backgroundBudget({ source: 'searxng', monthlyCap: 900, searxngDailyBudget: 500 }, { before: 0 })).toBe(400);
    expect(backgroundBudget({ source: 'searxng', monthlyCap: 900, searxngDailyBudget: 3 }, { before: 0 })).toBe(2);
    expect(backgroundBudget({ source: 'brave', monthlyCap: 30, searxngDailyBudget: 500 }, { before: 0 }, new Date('2026-11-01T00:00:00Z'))).toBe(1);
  });

  it('v0.21: the admin schedule uses the same 80 % background budget (none today when it rounds to 0)', async () => {
    await listing('https://shop-sched.test/p/a', { title: 'Sched A', checkedDaysAgo: 2 });
    const cfg = { source: 'searxng' as const, monthlyCap: 900, searxngDailyBudget: 1 };
    expect((await searchSchedule(cfg)).nextSearchAt).toBeNull();
    await query("insert into search_usage (day, source, queries) values ((now() at time zone 'UTC')::date, 'searxng', 8)");
    const s = await searchSchedule({ ...cfg, searxngDailyBudget: 10 });
    // 8 of 10 used = the background's 80 %: next search waits for tomorrow (UTC)
    expect(new Date(s.nextSearchAt!).getUTCHours()).toBe(0);
    expect(new Date(s.nextSearchAt!).getTime()).toBeGreaterThan(Date.now());
  });

  it('SearXNG: cold listings are searched daily while 80 % of the daily budget lasts; over it, the rest waits (not stamped)', async () => {
    // 80 % of 3 = 2 background queries
    await setCfg({ source: 'searxng', searxngDailyBudget: 3 });
    const a = await listing('https://shop-b.test/p/a', { title: 'Budget A', checkedDaysAgo: 1.2 });
    const b = await listing('https://shop-b.test/p/b', { title: 'Budget B', checkedDaysAgo: 1.1 });
    const c = await listing('https://shop-b.test/p/c', { title: 'Budget C', checkedDaysAgo: 1.05 });
    await runSearchPrices(sig);
    expect(queries).toHaveLength(2);
    const stamped = async (id: string) => (await query<{ recent: boolean }>("select search_checked_at > now() - interval '1 minute' as recent from listings where id = $1", [id]))[0]!.recent;
    expect([await stamped(a.id), await stamped(b.id), await stamped(c.id)]).toEqual([true, true, false]);
    await runSearchPrices(sig);
    expect(queries).toHaveLength(2);
  });

  it('Brave: today\'s share of the monthly cap is enforced', async () => {
    await setSecret('brave_key', KEY, user);
    await setCfg({ source: 'brave', monthlyCap: 1 });
    await listing('https://www.walmart.com/ip/A/111111111');
    await listing('https://www.walmart.com/ip/B/222222222');
    await runSearchPrices(sig);
    expect(queries).toHaveLength(1);
    expect(await query('select source, queries from search_usage')).toEqual([{ source: 'brave', queries: 1 }]);
  });

  it('off, or Brave without a key: no request; searchFallbackOn says so', async () => {
    searchDeps.source = real.source;
    braveDeps.fetch = vi.fn() as unknown as typeof braveDeps.fetch;
    await listing('https://www.walmart.com/ip/Sony/555555555');
    await deleteSecret('brave_key', user).catch(() => undefined);
    await setCfg({ source: 'brave' });
    expect(await searchFallbackOn()).toBe(false);
    await runSearchPrices(sig);
    await setCfg({ source: 'off' });
    expect(await searchFallbackOn()).toBe(false);
    await runSearchPrices(sig);
    expect(braveDeps.fetch).not.toHaveBeenCalled();
    // SearXNG counts as on only once the worker saw it healthy, and not after a newer error (review L10)
    await setCfg({ source: 'searxng' });
    expect(await searchFallbackOn()).toBe(false);
    await query("insert into search_health (source, ok_at) values ('searxng', now() - interval '1 minute')");
    expect(await searchFallbackOn()).toBe(true);
    await query("update search_health set error = 'searxng: request failed', error_at = now() where source = 'searxng'");
    expect(await searchFallbackOn()).toBe(false);
  });

  it('defaults to off until an admin picks a source', async () => {
    await query("delete from app_settings where key = 'search_fallback'");
    expect((await searchConfig()).source).toBe('off');
    await listing('https://www.walmart.com/ip/Sony/888888888');
    await runSearchPrices(sig);
    expect(queries).toHaveLength(0);
  });

  it('review M1: a failed search keeps the listing\'s turn, refunds the query and stops the run', async () => {
    const a = await listing('https://shop-m1.test/p/a', { title: 'M1 first', checkedDaysAgo: 3 });
    await listing('https://shop-m1.test/p/b', { title: 'M1 second', checkedDaysAgo: 2 });
    searchDeps.source = async () => ({ name: 'fake', search: async (q) => { queries.push(q); throw new Error('searxng: engines unavailable'); }, health: async () => undefined });
    await runSearchPrices(sig);
    expect(queries).toHaveLength(1);
    const [r] = await query<{ days: number }>('select extract(epoch from now() - search_checked_at) / 86400 as days from listings where id = $1', [a.id]);
    expect(Number(r!.days)).toBeGreaterThan(2.9);
    expect(await query('select queries from search_usage')).toEqual([{ queries: 0 }]);
    expect((await query<{ error: string }>("select error from search_health where source = 'searxng'"))[0]!.error).toBe('searxng: engines unavailable');
  });

  it('review M2: an error listing with a fresh page price is not searched; a page→search flip on a fresh page point sends no PriceChange', async () => {
    const fresh = await listing('https://shop-m2.test/p/fresh', { status: 'error', reason: 'no_product', title: 'M2 fresh page price' });
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - interval '1 day', 5000, true)", [fresh.id]);
    const blocked = await listing('https://shop-m2.test/p/blocked', { status: 'blocked', reason: 'blocked', title: 'M2 blocked' });
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - interval '1 hour', 5000, true)", [blocked.id]);
    reply = (q) => (q.includes('M2 blocked') ? [hit('https://shop-m2.test/p/blocked', 'M2', 'Now $45.00')] : []);
    const seen: PriceChange[] = [];
    await runSearchPrices(sig, { notify: async (e) => void seen.push(e) });
    expect(queries).toEqual(['site:shop-m2.test "M2 blocked"']);
    expect(await points(blocked.id)).toEqual([{ price_cents: 5000, source: 'page' }, { price_cents: 4500, source: 'search' }]);
    expect(seen).toEqual([]);
  });

  it('review L3: stale (> cold interval + 1 day) search points and gone listings are not priced', async () => {
    const old = await listing('https://shop-l3.test/p/old', { title: 'L3 old' });
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock, source) values ($1, now() - interval '6 days', 1000, true, 'search')", [old.id]);
    const recent = await listing('https://shop-l3.test/p/recent', { title: 'L3 recent' });
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock, source) values ($1, now() - interval '4 days', 2000, true, 'search')", [recent.id]);
    const gone = await listing('https://shop-l3.test/p/gone', { status: 'gone', title: 'L3 gone' });
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock, source) values ($1, now() - interval '1 hour', 3000, true, 'search')", [gone.id]);
    expect((await getDealStats(old.productId, user)).current).toBeNull();
    expect((await getDealStats(recent.productId, user)).current).toMatchObject({ cents: 2000, viaSearch: true });
    expect((await getDealStats(gone.productId, user)).current).toBeNull();
  });

  it('SearXNG health: an unreachable service is recorded and nothing is searched', async () => {
    await listing('https://www.walmart.com/ip/Sony/777777777');
    health = async () => { throw new Error('searxng: request failed'); };
    await runSearchPrices(sig);
    expect(queries).toHaveLength(0);
    expect(await query('select source, error from search_health')).toEqual([{ source: 'searxng', error: 'searxng: request failed' }]);
  });

  it('the Brave key never appears in logs or errors, even when Brave fails', async () => {
    searchDeps.source = real.source;
    await setSecret('brave_key', KEY, user);
    await setCfg({ source: 'brave', monthlyCap: 100_000 });
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
    await listing('https://www.walmart.com/ip/Sony/333333333');
    await listing('https://www.walmart.com/ip/Sony/444444444');
    let i = 0;
    braveDeps.fetch = (async () => {
      if (i++ === 0) throw new Error(`boom x-subscription-token: ${KEY}`);
      return new Response(`{"error":"${KEY}"}`, { status: 401 });
    }) as typeof braveDeps.fetch;
    // a failure stops the run (review M1): the second run meets the 401
    await runSearchPrices(sig);
    await runSearchPrices(sig);
    spy.mockRestore();
    expect(logs.length).toBe(2);
    expect(logs.join('\n')).not.toContain(KEY);
    expect(logs.join('\n')).toMatch(/brave: (request failed|HTTP 401)/);
    expect(JSON.stringify(await query('select * from search_health'))).not.toContain(KEY);
  });
});
