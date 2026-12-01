import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { externalHistoryFor, getProductPage } from './product';

afterAll(() => pool.end());

const L = (retailer: string, url: string, external_id: string | null = null) => ({ retailer, url, external_id });
const link = (asin: string) => ({ label: 'camelcamelcamel', url: `https://camelcamelcamel.com/product/${asin}` });

describe('externalHistoryFor', () => {
  it('uses external_id, else /dp/ and /gp/product/ paths', () => {
    expect(externalHistoryFor([L('amazon.com', 'https://amazon.com/x', 'B08N5WRWNW')])).toEqual(link('B08N5WRWNW'));
    // v0.21: each Amazon store's own camelcamelcamel site; a store it doesn't cover gets no link
    expect(externalHistoryFor([L('amazon.co.uk', 'https://www.amazon.co.uk/Some-Title/dp/B08N5WRWNW/ref=x?th=1')])).toEqual({ label: 'camelcamelcamel', url: 'https://uk.camelcamelcamel.com/product/B08N5WRWNW' });
    expect(externalHistoryFor([L('amazon.de', 'https://amazon.de/gp/product/B08N5WRWNW')])).toEqual({ label: 'camelcamelcamel', url: 'https://de.camelcamelcamel.com/product/B08N5WRWNW' });
    expect(externalHistoryFor([L('amazon.in', 'https://www.amazon.in/dp/B08N5WRWNW')])).toBeNull();
  });
  it('null for non-Amazon, bad ASIN, or no ASIN', () => {
    expect(externalHistoryFor([L('shop.example', 'https://shop.example/dp/B08N5WRWNW', 'B08N5WRWNW')])).toBeNull();
    expect(externalHistoryFor([L('amazon.com', 'https://amazon.com/dp/short')])).toBeNull();
    expect(externalHistoryFor([L('amazon.com', 'https://amazon.com/s?k=tv', 'bad id!')])).toBeNull();
    expect(externalHistoryFor([])).toBeNull();
  });
});

describe('ProductPage.externalHistory visibility (A7)', () => {
  it('only from listings visible to the viewer', async () => {
    const mk = async (email: string) => (await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [email]))[0]!.id;
    const owner = await mk('eh1@test');
    const other = await mk('eh2@test');
    const [p] = await query<{ id: string }>("insert into products (title) values ('Amz') returning id");
    await query("insert into listings (product_id, retailer, url, external_id, created_by) values ($1, 'amazon.com', 'https://amazon.com/dp/B08N5WRWNW', 'B08N5WRWNW', $2)", [p!.id, other]);
    expect((await getProductPage(p!.id, owner)).externalHistory).toBeNull();
    expect((await getProductPage(p!.id, other)).externalHistory).toEqual(link('B08N5WRWNW'));
    await query("update listings set created_at = now() - interval '31 days' where product_id = $1", [p!.id]);
    expect((await getProductPage(p!.id, owner)).externalHistory).toEqual(link('B08N5WRWNW'));
  });
});

describe('R1 v0.15: ProductPage listings expose a store URL only once vouched for', () => {
  it('gone, blocked and never-checked listings carry url null; checked ok/error listings keep it', async () => {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`vu${Date.now()}@test`]);
    const [p] = await query<{ id: string }>("insert into products (title) values ('V') returning id");
    const mk = async (status: string, priced: boolean) => {
      const url = `https://s-${status}-${priced}.example/p`;
      const [l] = await query<{ id: string }>('insert into listings (product_id, retailer, url, status, created_by) values ($1, $2, $3, $4, $5) returning id', [p!.id, new URL(url).hostname, url, status, u!.id]);
      if (priced) await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), 1000, true)', [l!.id]);
      return url;
    };
    const urls = { ok: await mk('ok', true), err: await mk('error', true), fresh: await mk('ok', false), gone: await mk('gone', true), blocked: await mk('blocked', true) };
    const byHost = new Map((await getProductPage(p!.id, u!.id)).listings.map((l) => [l.retailer, l.url]));
    const at = (url: string) => byHost.get(new URL(url).hostname);
    expect(at(urls.ok)).toBe(urls.ok);
    expect(at(urls.err)).toBe(urls.err);
    expect(at(urls.fresh)).toBeNull();
    expect(at(urls.gone)).toBeNull();
    expect(at(urls.blocked)).toBeNull();
  });
});
