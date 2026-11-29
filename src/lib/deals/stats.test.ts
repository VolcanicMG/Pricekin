import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession } from '@/lib/auth/session';
import { GET as productGet } from '@/app/api/products/[id]/route';
import { GET as historyGet } from '@/app/api/products/[id]/history/route';
import { getDealStats } from './stats';
import { search } from '@/lib/search/search';
import { scoreDeal, type ScoreInput } from './score';

afterAll(() => pool.end());

const V = '00000000-0000-4000-8000-0000000000aa'; // stranger viewer: sees only listings >= 30 d old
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
  it('out of stock caps buy at fair', () => {
    const series = hist(60, () => 10000);
    const s = scoreDeal(base({ series, firstSeen: day(60), current: cur(9000, 'shop.example', false) }));
    expect(s.verdict).toBe('fair');
  });
});

let n = 0;
async function product(): Promise<string> {
  const [p] = await query<{ id: string }>("insert into products (title) values ($1) returning id", [`P${++n}`]);
  return p!.id;
}
/** Listings are backdated 31 d (visible to all, A7) unless `createdBy` is given: then fresh. */
async function listing(productId: string, retailer: string, status = 'ok', createdBy: string | null = null): Promise<string> {
  const [l] = await query<{ id: string }>(
    `insert into listings (product_id, retailer, url, status, created_by, created_at)
     values ($1, $2, $3, $4, $5, now() - make_interval(days => $6::int)) returning id`,
    [productId, retailer, `https://${retailer}/p/${++n}`, status, createdBy, createdBy ? 0 : 31],
  );
  return l!.id;
}
const point = (l: string, daysAgo: number, cents: number, inStock = true, list: number | null = null) =>
  query("insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents) values ($1, now() - make_interval(days => $2::int), $3, $4, $5)", [l, daysAgo, cents, inStock, list]);

describe('scorer regressions', () => {
  it('R-8: ties do not claim "Cheaper than 100%"', () => {
    const s = scoreDeal(base({ series: hist(60, () => 10000), firstSeen: day(60), current: cur(10000) }));
    expect(s.reasons[1] ?? s.reasons[0]).toContain('Cheaper than 0% of');
    expect(s.reasons.join(' ')).not.toContain('100%');
  });
  it('R-7b: zero/negative prices never produce Infinity or NaN', () => {
    const series = hist(60, () => 0);
    const s = scoreDeal(base({ series, firstSeen: day(60), listCents: 5000, current: cur(100) }));
    expect(s.reasons.join(' ')).not.toMatch(/Infinity|NaN/);
    expect(s.fakeSale).toBeNull();
    expect(s.windows).toEqual([]);
  });
});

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
    const d = await getDealStats(p, V);
    expect(d.currency).toBe('USD');
    expect(d.current).toMatchObject({ cents: 5000, retailer: 'a.example', inStock: true });
    expect(d.listCents).toBe(9000);
    expect(d.otherRetailers).toEqual([{ retailer: 'c.example', cents: 5500, listingId: c }]);
    expect(d.verdict).toBe('buy');
  });
  it('falls back to out-of-stock and null when nothing priced', async () => {
    const p = await product();
    expect((await getDealStats(p, V)).current).toBeNull();
    const a = await listing(p, 'a.example');
    await point(a, 0, 4000, false);
    expect((await getDealStats(p, V)).current).toMatchObject({ cents: 4000, inStock: false });
  });
  it('builds windows from stored history', async () => {
    const p = await product();
    const a = await listing(p, 'a.example');
    for (let i = 0; i < 45; i++) await point(a, i, 10000 + (i % 5) * 100);
    const d = await getDealStats(p, V);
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

describe('A7 listing visibility', () => {
  async function user(): Promise<{ id: string; ck: string }> {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`v${++n}@test`]);
    return { id: u!.id, ck: `__Host-pk_session=${(await createSession(u!.id)).token}` };
  }
  const get = (path: string, ck: string, id: string, h = false) =>
    (h ? historyGet : productGet)(new Request(`http://x${path}`, { headers: { cookie: ck } }), { params: Promise.resolve({ id }) });

  it('hides another user\'s fresh listing until 30 d, except to creator/trackers', async () => {
    const owner = await user();
    const other = await user();
    const tracker = await user();
    const p = await product();
    const ownerL = await listing(p, 'owner.example', 'ok', owner.id);
    await point(ownerL, 0, 6000);
    const otherL = await listing(p, 'other.example', 'ok', other.id);
    await point(otherL, 0, 4000);
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [otherL, tracker.id]);

    const saw = async (u: { id: string; ck: string }) => {
      const page = await (await get('/x', u.ck, p)).json();
      const hist = await (await get('/x', u.ck, p, true)).json();
      const s = await search({ q: 'P' + (await query<{ title: string }>('select title from products where id=$1', [p]))[0]!.title.slice(1) }, u.id);
      return { retailers: page.listings.map((l: { retailer: string }) => l.retailer).sort(), current: page.deal.current?.cents, others: page.deal.otherRetailers.length, hist: hist.points.length, best: s.results.find((r) => r.productId === p)?.best?.cents };
    };
    expect(await saw(owner)).toEqual({ retailers: ['owner.example'], current: 6000, others: 0, hist: 1, best: 6000 });
    for (const u of [other, tracker]) expect(await saw(u)).toEqual({ retailers: ['other.example'], current: 4000, others: 0, hist: 1, best: 4000 });
    expect((await getDealStats(p, V)).current).toBeNull();

    await query('update listings set created_at = now() - interval \'31 days\' where id = $1', [otherL]);
    expect(await saw(owner)).toMatchObject({ retailers: ['other.example', 'owner.example'], current: 4000, others: 1, hist: 2, best: 4000 });
    expect((await getDealStats(p, V)).current?.cents).toBe(4000);
  });

  it('no visible listings: 200 with empty listings and unknown verdict', async () => {
    const a = await user();
    const b = await user();
    const p = await product();
    await point(await listing(p, 'x.example', 'ok', b.id), 0, 100);
    const res = await get('/x', a.ck, p);
    expect(res.status).toBe(200);
    const page = await res.json();
    expect(page.listings).toEqual([]);
    expect(page.deal.verdict).toBe('unknown');
    expect(page.deal.current).toBeNull();
  });
});

describe('merged products', () => {
  it('page, stats and history for a merged product return the target', async () => {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`m${++n}@test`]);
    const ck = `__Host-pk_session=${(await createSession(u!.id)).token}`;
    const p1 = await product();
    const p2 = await product();
    await point(await listing(p2, 'a.example'), 0, 7700);
    await query('update products set merged_into = $1 where id = $2', [p2, p1]);
    const ctx = { params: Promise.resolve({ id: p1 }) };
    const page = await (await productGet(new Request('http://x/x', { headers: { cookie: ck } }), ctx)).json();
    expect(page.id).toBe(p2);
    expect(page.deal.productId).toBe(p2);
    expect(page.deal.current.cents).toBe(7700);
    const d = await getDealStats(p1, V);
    expect(d.productId).toBe(p2);
    expect(d.current?.cents).toBe(7700);
    const h = await (await historyGet(new Request('http://x/x', { headers: { cookie: ck } }), ctx)).json();
    expect(h.points).toHaveLength(1);
  });
});

describe('L-8 stale error listings', () => {
  const setStatus = (l: string, status: string) => query('update listings set status = $2 where id = $1', [l, status]);
  it('L-8: a failed listing still prices for 3 days, with a plain reason; older, gone and blocked do not', async () => {
    const p = await product();
    const a = await listing(p, 'a.example');
    await point(a, 1, 5000);
    await setStatus(a, 'error');
    const d = await getDealStats(p, V);
    expect(d.current).toMatchObject({ cents: 5000, retailer: 'a.example' });
    expect(d.reasons.join(' ')).toMatch(/Last price check at a\.example failed; showing the price from 1 day ago\./);

    const q = await product();
    const old = await listing(q, 'a.example');
    await point(old, 4, 5000);
    await setStatus(old, 'error');
    expect((await getDealStats(q, V)).current).toBeNull();
    for (const st of ['gone', 'blocked']) {
      const r = await product();
      const l = await listing(r, 'a.example');
      await point(l, 0, 5000);
      await setStatus(l, st);
      expect((await getDealStats(r, V)).current).toBeNull();
    }
  });
});
