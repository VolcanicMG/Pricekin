import { afterAll, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession } from '@/lib/auth/session';
import { GET } from '@/app/api/search/route';
import * as rateLimit from '@/lib/http/rateLimit';
import type { ParsedQuery } from '@/lib/types';
import { getDealStats } from '@/lib/deals/stats';
import { hasSearchableProducts, search } from './search';

const aiMock = vi.hoisted(() => ({ fn: vi.fn<() => Promise<ParsedQuery | null>>(async () => null) }));
vi.mock('./ai', () => ({ rewriteQuery: aiMock.fn }));

afterAll(() => pool.end());

let n = 0;
async function prod(title: string, o: { category?: string; brand?: string; price?: number; inStock?: boolean; retailer?: string; createdBy?: string } = {}): Promise<string> {
  const [p] = await query<{ id: string }>('insert into products (title, category, brand) values ($1, $2, $3) returning id', [title, o.category ?? null, o.brand ?? null]);
  // A7/V8-1: a product is searchable only through visible listings, so every fixture has one (backdated 31 d unless createdBy is given).
  const [l] = await query<{ id: string }>(
    "insert into listings (product_id, retailer, url, created_by, created_at) values ($1, $2, $3, $4, now() - make_interval(days => $5::int)) returning id",
    [p!.id, o.retailer ?? `s${++n}.example`, `https://s${++n}.example/${n}`, o.createdBy ?? null, o.createdBy ? 0 : 31],
  );
  if (o.price !== undefined) await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), $2, $3)', [l!.id, o.price, o.inStock ?? true]);
  return p!.id;
}
const U = '00000000-0000-4000-8000-000000000001';

describe('search', () => {
  it('fulltext, synonym, fuzzy and price filters with matchReason', async () => {
    const tv = await prod('Zyxel 65 inch Television', { category: 'Electronics', price: 49900 });
    const cheapTv = await prod('Zyxel 32 inch Television', { price: 15000 });
    await prod('Quuxware Banana Slicer', { price: 900 });

    const ft = await search({ q: 'zyxel television' }, U);
    expect(ft.results.map((r) => r.productId).sort()).toEqual([tv, cheapTv].sort());
    expect(ft.results[0]!.matchReason).toContain('fulltext');

    const syn = await search({ q: 'zyxel tv' }, U);
    expect(syn.parsed).toMatchObject({ category: 'tv', terms: ['zyxel'] });
    expect(syn.results.map((r) => r.productId).sort()).toEqual([tv, cheapTv].sort());

    const cover = await prod('Zyxel Phone Cover', { price: 900 });
    const viaSyn = await search({ q: 'zyxel cases' }, U);
    expect(viaSyn.results[0]!.productId).toBe(cover);
    expect(viaSyn.results[0]!.matchReason).toContain('synonym cases→cover');

    const typo = await search({ q: 'quuxwear bananna slicr' }, U);
    expect(typo.results).toHaveLength(1);
    expect(typo.results[0]!.matchReason).toBe('fuzzy');

    const cap = await search({ q: 'zyxel television under $200' }, U);
    expect(cap.parsed.maxCents).toBe(20000);
    expect(cap.results.map((r) => r.productId)).toEqual([cheapTv]);
    expect(cap.results[0]!.best?.cents).toBe(15000);

    const range = await search({ q: 'zyxel television $300-$600' }, U);
    expect(range.results.map((r) => r.productId)).toEqual([tv]);
    expect(range.results[0]!.matchReason).toContain('category tv');
  });

  it('size is a filter', async () => {
    await prod('Gadgetron 55 inch Monitorz');
    const b = await prod('Gadgetron 27" Monitorz');
    const r = await search({ q: 'gadgetron monitorz 27 inch' }, U);
    expect(r.results.map((x) => x.productId)).toEqual([b]);
  });

  it('empty query returns nothing; limit is clamped; hostile input is inert', async () => {
    expect((await search({ q: '   ' }, U)).results).toEqual([]);
    for (let i = 0; i < 3; i++) await prod(`Limitium widget ${i}`);
    expect((await search({ q: 'limitium', limit: 2 }, U)).results).toHaveLength(2);
    expect((await search({ q: 'limitium', limit: 9999 }, U)).results.length).toBeLessThanOrEqual(50);
    await expect(search({ q: `'; drop table products; -- "unbalanced (` }, U)).resolves.toBeTruthy();
    expect((await query('select 1 from products limit 1')).length).toBe(1);
  });

  it('ai=true uses the rewriter, null falls back to rules', async () => {
    const p = await prod('Rewritium gizmo');
    aiMock.fn.mockResolvedValueOnce({ terms: ['rewritium'], specs: {} });
    const viaAi = await search({ q: 'something unparseable', ai: true }, U);
    expect(viaAi.usedAi).toBe(true);
    expect(viaAi.results.map((r) => r.productId)).toContain(p);
    const fallback = await search({ q: 'rewritium', ai: true }, U);
    expect(fallback.usedAi).toBe(false);
    expect(fallback.results.map((r) => r.productId)).toContain(p);
    const noAi = await search({ q: 'rewritium' }, U);
    expect(noAi.usedAi).toBe(false);
  });
});

describe('search understands queries (ranking)', () => {
  // Seeded catalog with a unique marker brand-ish word per test keeps cases independent of other fixtures.
  it('"4K tv under $500": filters by category, resolution and price; no word is required', async () => {
    const hit = await prod('Vexora 55" 4K UHD Smart TV', { category: 'tv', price: 42900 });
    const uhdTitle = await prod('Vexora 50 inch Ultra HD 2160p Television', { price: 29900 });
    await prod('Vexora 55" 4K UHD Smart TV Pro', { category: 'tv', price: 79900 });
    await prod('Vexora 43" 1080p Smart TV', { category: 'tv', price: 19900 });
    await prod('Vexora 4K Webcam', { category: 'computers', price: 9900 });
    const r = await search({ q: 'vexora 4K tv under $500' }, U);
    expect(r.parsed).toMatchObject({ category: 'tv', maxCents: 50000, specs: { resolution: '4K' }, terms: ['vexora'] });
    expect(r.results.map((x) => x.productId).sort()).toEqual([hit, uhdTitle].sort());
  });

  it('brand + connectivity + plural category: brand filters, wireless ranks first', async () => {
    const wireless = await prod('Sennheiser Q900 Wireless Noise Cancelling Earbuds Qorvex', { price: 18000 });
    const wired = await prod('Sennheiser Q7 Wired Earbuds Qorvex', { price: 5000 });
    await prod('Bose QC Qorvex Wireless Earbuds', { price: 15000 });
    const r = await search({ q: 'sennheiser wireless earbuds qorvex under 200 bucks' }, U);
    expect(r.parsed.specs).toMatchObject({ brand: 'Sennheiser', connectivity: 'wireless' });
    expect(r.results.map((x) => x.productId)).toEqual([wireless, wired]);
  });

  it('extra words rank instead of excluding', async () => {
    const both = await prod('Plumtree iPhone 15 Clear Case', { price: 1500 });
    const one = await prod('Plumtree iPhone 15 Screen Protector', { price: 900 });
    const r = await search({ q: 'plumtree iphone 15 case' }, U);
    expect(r.results.map((x) => x.productId).slice(0, 2)).toEqual([both, one]);
  });

  it('"cheapest" orders by price; storage spec filters', async () => {
    const a = await prod('Kestrite 1TB NVMe SSD', { price: 8900 });
    const b = await prod('Kestrite 1 TB SATA SSD', { price: 5900 });
    await prod('Kestrite 2TB NVMe SSD', { price: 12900 });
    const r = await search({ q: 'cheap kestrite 1tb ssd' }, U);
    expect(r.results.map((x) => x.productId)).toEqual([b, a]);
  });

  it('"around $300" is a ±15% window; plural category words match', async () => {
    const in1 = await prod('Ondrel 27 inch Monitor', { price: 31000 });
    await prod('Ondrel 32 inch Monitor', { price: 40000 });
    const r = await search({ q: 'ondrel monitors around $300' }, U);
    expect(r.parsed).toMatchObject({ minCents: 25500, maxCents: 34500 });
    expect(r.results.map((x) => x.productId)).toEqual([in1]);
  });

  it('hasSearchableProducts reflects A7 visibility', async () => {
    expect(await hasSearchableProducts(U)).toBe(true);
  });
});

describe('search cost and consistency', () => {
  it('verdict and best equal getDealStats for the same viewer', async () => {
    const p = await prod('Consistium thing', { price: 5000 });
    const [l] = await query<{ id: string }>('select id from listings where product_id = $1', [p]);
    for (let i = 1; i < 45; i++) await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - make_interval(days => $2::int), $3, true)", [l!.id, i, 9000 + i]);
    const r = (await search({ q: 'consistium' }, U)).results.find((x) => x.productId === p)!;
    const d = await getDealStats(p, U);
    expect(d.verdict).toBe('buy');
    expect(r.verdict).toBe(d.verdict);
    expect(r.best).toEqual(d.current);
  });

  it('uses a constant number of queries regardless of result count', async () => {
    for (let i = 0; i < 25; i++) await prod(`Constantium unit ${i}`, { price: 1000 + i });
    const spy = vi.spyOn(pool, 'query');
    const r = await search({ q: 'constantium', limit: 20 }, U);
    const count = spy.mock.calls.length;
    spy.mockRestore();
    expect(r.results).toHaveLength(20);
    expect(count).toBeLessThanOrEqual(6);
  });
});

describe('L-13 / L-8 in search', () => {
  it('L-13: the page edge cannot hide a better verdict inside the same relevance bucket', async () => {
    await prod('Ranktium aaa', { price: 5000 });
    await prod('Ranktium bbb', { price: 5000 });
    const z = await prod('Ranktium zzz', { price: 5000 });
    const [l] = await query<{ id: string }>('select id from listings where product_id = $1', [z]);
    for (let i = 1; i < 45; i++) await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now() - make_interval(days => $2::int), 10000, true)', [l!.id, i]);
    const r = await search({ q: 'ranktium', limit: 2 }, U);
    expect(r.results[0]!.productId).toBe(z);
    expect(r.results[0]!.verdict).toBe('buy');
  });

  it('L-8: search price filter agrees with stats for a freshly failed listing', async () => {
    const p = await prod('Staleium thing', { price: 2000 });
    await query("update listings set status = 'error' where product_id = $1", [p]);
    const r = await search({ q: 'staleium under $50' }, U);
    expect(r.results.map((x) => x.productId)).toEqual([p]);
    expect(r.results[0]!.best?.cents).toBe(2000);
  });
});

describe('search merged products', () => {
  it('never returns a merged product', async () => {
    const p1 = await prod('Mergium placeholder');
    const p2 = await prod('Mergium real', { price: 100 });
    await query('update products set merged_into = $1 where id = $2', [p2, p1]);
    const ids = (await search({ q: 'mergium' }, U)).results.map((r) => r.productId);
    expect(ids).toEqual([p2]);
  });
});

describe('GET /api/search', () => {
  async function cookie(): Promise<string> {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`sr${++n}@test`]);
    return `__Host-pk_session=${(await createSession(u!.id)).token}`;
  }
  const req = (qs: string, ck?: string) => new Request(`http://x/api/search?${qs}`, { headers: ck ? { cookie: ck } : {} });

  it('auth, validation and the expensive bucket for ai', async () => {
    expect((await GET(req('q=tv'))).status).toBe(401);
    const ck = await cookie();
    expect((await GET(req('', ck))).status).toBe(400);
    expect((await GET(req(`q=${'x'.repeat(201)}`, ck))).status).toBe(400);
    expect((await GET(req('q=tv&extra=1', ck))).status).toBe(400);
    expect((await GET(req('q=tv&ai=maybe', ck))).status).toBe(400);
    const spy = vi.spyOn(rateLimit, 'take');
    expect((await GET(req('q=tv', ck))).status).toBe(200);
    expect(spy).not.toHaveBeenCalledWith('expensive', expect.anything());
    const res = await GET(req('q=tv&ai=true', ck));
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith('expensive', expect.any(String));
    expect((await res.json()).usedAi).toBe(false);
  });
});
