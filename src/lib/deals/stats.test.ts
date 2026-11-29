import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession } from '@/lib/auth/session';
import { GET as productGet } from '@/app/api/products/[id]/route';
import { GET as historyGet } from '@/app/api/products/[id]/history/route';
import { getDealStats } from './stats';
import { scoreDeal, type ScoreInput } from './score';

afterAll(() => pool.end());

const NOW = new Date('2026-06-15T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const cur = (cents: number, retailer = 'shop.example', inStock = true) => ({ cents, retailer, listingId: 'l1', inStock });
const base = (o: Partial<ScoreInput>): ScoreInput => ({ now: NOW, currency: 'USD', current: cur(10000), listCents: null, others: [], series: [], firstSeen: null, ...o });
/** n days of history, one daily price from `f(i)`. */
const hist = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ day: day(n - i), cents: f(i) }));

describe('scoreDeal (pure)', () => {
  it('no price -> unknown', () => {
    expect(scoreDeal(base({ current: null })).verdict).toBe('unknown');
  });
  it('thin data with nothing to compare is unknown with an honest reason', () => {
    const s = scoreDeal(base({ firstSeen: day(2) }));
    expect(s.verdict).toBe('unknown');
    expect(s.windows).toHaveLength(0);
    expect(s.reasons.join(' ')).toMatch(/Only 2 days of price history/);
  });
  it('thin: big list discount alone is only fair; confirmed by cross-retailer is buy', () => {
    const a = scoreDeal(base({ listCents: 15000, firstSeen: day(3) }));
    expect(a.verdict).toBe('fair');
    const b = scoreDeal(base({ listCents: 15000, firstSeen: day(3), others: [{ retailer: 'b.example', cents: 10500, listingId: 'l2' }] }));
    expect(b.verdict).toBe('buy');
  });
  it('thin: a cheaper retailer means wait', () => {
    const s = scoreDeal(base({ firstSeen: day(3), others: [{ retailer: 'b.example', cents: 8000, listingId: 'l2' }] }));
    expect(s.verdict).toBe('wait');
    expect(s.reasons.join(' ')).toContain('b.example has it for $20.00 less');
  });
  it('full history: low price is buy, high price is wait, middle is fair', () => {
    const series = hist(60, (i) => 10000 + (i % 10) * 100);
    expect(scoreDeal(base({ series, firstSeen: day(60), current: cur(9900) })).verdict).toBe('buy');
    expect(scoreDeal(base({ series, firstSeen: day(60), current: cur(11200) })).verdict).toBe('wait');
    expect(scoreDeal(base({ series, firstSeen: day(60), current: cur(10450) })).verdict).toBe('fair');
  });
  it('windows appear as history grows; percentile365 needs 90+ days', () => {
    const s60 = scoreDeal(base({ series: hist(60, () => 10000), firstSeen: day(60) }));
    expect(s60.windows.map((w) => w.days)).toEqual([30, 90]);
    expect(s60.percentile365).toBeNull();
    const s120 = scoreDeal(base({ series: hist(120, () => 10000), firstSeen: day(120) }));
    expect(s120.windows.map((w) => w.days)).toEqual([30, 90, 365]);
    expect(s120.percentile365).toBe(0);
  });
  it('flags an inflated list price only with enough data', () => {
    const series = hist(60, () => 10000);
    expect(scoreDeal(base({ series, firstSeen: day(60), listCents: 14000 })).fakeSale?.flagged).toBe(true);
    expect(scoreDeal(base({ series, firstSeen: day(60), listCents: 10500 })).fakeSale).toEqual({ flagged: false });
    expect(scoreDeal(base({ firstSeen: day(5), listCents: 14000 })).fakeSale).toBeNull();
  });
  it('seasonal needs a year and a real dip', () => {
    const series = Array.from({ length: 365 }, (_, i) => {
      const d = day(364 - i);
      return { day: d, cents: d.getUTCMonth() === 10 ? 8000 : 10000 };
    });
    expect(scoreDeal(base({ series, firstSeen: day(365) })).seasonal).toMatch(/November/);
    expect(scoreDeal(base({ series, firstSeen: day(200) })).seasonal).toBeNull();
  });
  it('out of stock caps buy at fair; API-only retailer gets a plain-English note', () => {
    const series = hist(60, () => 10000);
    const s = scoreDeal(base({ series, firstSeen: day(60), current: cur(9000, 'bestbuy.com', false), liveOnly: ['bestbuy.com'] }));
    expect(s.verdict).toBe('fair');
    expect(s.reasons.join(' ')).toContain("bestbuy.com price shown live; its history isn't stored (retailer terms).");
  });
});

let n = 0;
async function product(): Promise<string> {
  const [p] = await query<{ id: string }>("insert into products (title) values ($1) returning id", [`P${++n}`]);
  return p!.id;
}
async function listing(productId: string, retailer: string, status = 'ok'): Promise<string> {
  const [l] = await query<{ id: string }>(
    'insert into listings (product_id, retailer, url, status) values ($1, $2, $3, $4) returning id',
    [productId, retailer, `https://${retailer}/p/${++n}`, status],
  );
  return l!.id;
}
const point = (l: string, daysAgo: number, cents: number, inStock = true, list: number | null = null) =>
  query("insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents) values ($1, now() - make_interval(days => $2::int), $3, $4, $5)", [l, daysAgo, cents, inStock, list]);

describe('getDealStats (db)', () => {
  it('prefers cheapest in-stock, lists others, ignores non-ok listings', async () => {
    const p = await product();
    const a = await listing(p, 'a.example');
    const b = await listing(p, 'b.example');
    const c = await listing(p, 'c.example');
    const dead = await listing(p, 'd.example', 'gone');
    await point(a, 0, 5000, true, 9000);
    await point(b, 0, 4000, false);
    await point(c, 0, 5500);
    await point(dead, 0, 100);
    const d = await getDealStats(p);
    expect(d.currency).toBe('USD');
    expect(d.current).toMatchObject({ cents: 5000, retailer: 'a.example', inStock: true });
    expect(d.listCents).toBe(9000);
    expect(d.otherRetailers).toEqual([{ retailer: 'c.example', cents: 5500, listingId: c }]);
    expect(d.verdict).toBe('buy');
  });
  it('falls back to out-of-stock and null when nothing priced', async () => {
    const p = await product();
    expect((await getDealStats(p)).current).toBeNull();
    const a = await listing(p, 'a.example');
    await point(a, 0, 4000, false);
    expect((await getDealStats(p)).current).toMatchObject({ cents: 4000, inStock: false });
  });
  it('excludes API-only retailer history but still shows the live price', async () => {
    const p = await product();
    const bb = await listing(p, 'bestbuy.com');
    for (let i = 0; i < 40; i++) await point(bb, i, 10000 + i);
    const d = await getDealStats(p);
    expect(d.current?.retailer).toBe('bestbuy.com');
    expect(d.windows).toEqual([]);
    expect(d.historyDays).toBe(0);
    expect(d.reasons.join(' ')).toContain('price shown live');
  });
  it('builds windows from stored history', async () => {
    const p = await product();
    const a = await listing(p, 'a.example');
    for (let i = 0; i < 45; i++) await point(a, i, 10000 + (i % 5) * 100);
    const d = await getDealStats(p);
    expect(d.historyDays).toBeGreaterThanOrEqual(44);
    expect(d.windows.map((w) => w.days)).toEqual([30, 90]);
    expect(d.verdict).not.toBe('unknown');
  });
});

describe('product routes', () => {
  async function cookie(): Promise<string> {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`pr${++n}@test`]);
    return `__Host-pk_session=${(await createSession(u!.id)).token}`;
  }
  const req = (path: string, ck?: string) => new Request(`http://x${path}`, { headers: ck ? { cookie: ck } : {} });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

  it('requires a session, 404s bad/unknown ids', async () => {
    expect((await productGet(req('/api/products/x'), ctx('x'))).status).toBe(401);
    const ck = await cookie();
    expect((await productGet(req('/api/products/x', ck), ctx('x'))).status).toBe(404);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await productGet(req('/x', ck), ctx(unknown))).status).toBe(404);
    expect((await historyGet(req('/x', ck), ctx(unknown))).status).toBe(404);
  });
  it('returns the product page and history', async () => {
    const ck = await cookie();
    const p = await product();
    const a = await listing(p, 'a.example');
    await point(a, 3, 5100);
    await point(a, 0, 5000);
    const page = await (await productGet(req('/x', ck), ctx(p))).json();
    expect(page.id).toBe(p);
    expect(page.listings[0]).toMatchObject({ retailer: 'a.example', currentCents: 5000, inStock: true });
    expect(page.deal.current.cents).toBe(5000);
    const h = await (await historyGet(req(`/x?days=2`, ck), ctx(p))).json();
    expect(h.points).toHaveLength(1);
    const h2 = await (await historyGet(req(`/x`, ck), ctx(p))).json();
    expect(h2.points.map((x: { cents: number }) => x.cents)).toEqual([5100, 5000]);
    expect((await historyGet(req('/x?days=400', ck), ctx(p))).status).toBe(400);
    expect((await historyGet(req('/x?days=0', ck), ctx(p))).status).toBe(400);
  });
});
