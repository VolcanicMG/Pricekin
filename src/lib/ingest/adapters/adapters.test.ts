import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { SafeFetch } from '@/lib/types';
import { BlockedError, GoneError } from '../errors';
import { createPoliteFetch } from '../politeFetch';
import { extract, pickAdapter } from './index';
import { resetEbayToken } from './ebay';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const sig = () => new AbortController().signal;

/** Polite fetch over a fixture map (robots 404, no spacing). Records request URLs. */
function net(routes: Record<string, { status?: number; body: string }>) {
  const calls: { url: string; headers?: Record<string, string> }[] = [];
  const safe: SafeFetch = async (url, o) => {
    calls.push({ url, headers: o?.headers });
    const r = routes[url];
    return new Response(r?.body ?? 'nf', { status: r?.status ?? (r ? 200 : 404) });
  };
  return { f: createPoliteFetch(safe, { hostIntervalMs: 0 }), calls };
}

const ENV = ['BESTBUY_API_KEY', 'EBAY_CLIENT_ID', 'EBAY_CLIENT_SECRET'] as const;
afterEach(() => {
  for (const k of ENV) delete process.env[k];
  resetEbayToken();
});

describe('jsonld', () => {
  it('extracts a Product from @graph, cleans text, picks the cheapest offer', async () => {
    const u = new URL('https://shop.example.com/p/trail-runner-2');
    const { f } = net({ [u.href]: { body: fx('product-jsonld.html') } });
    expect((await pickAdapter(u)).name).toBe('jsonld');
    expect(await extract(u, f, sig())).toEqual({
      source: 'jsonld',
      title: 'Acme Trail Runner 2',
      brand: 'Acme',
      category: 'Shoes',
      gtin: '0123456789012',
      model: 'ATR2',
      externalId: 'ATR2-BLK-10',
      priceCents: 129950,
      listPriceCents: 159900,
      inStock: true,
      imageUrl: 'https://shop.example.com/img/atr2-1.jpg',
      unitQty: null,
      unitKind: null,
    });
  });

  it('fails when there is no Product', async () => {
    const u = new URL('https://shop.example.com/none');
    const { f } = net({ [u.href]: { body: fx('product-nojsonld.html') } });
    await expect(extract(u, f, sig())).rejects.toThrow(/no schema.org Product/);
  });

  it('propagates blocked and gone', async () => {
    const u = new URL('https://shop.example.com/x');
    await expect(extract(u, net({ [u.href]: { status: 403, body: '' } }).f, sig())).rejects.toBeInstanceOf(BlockedError);
    await expect(extract(u, net({}).f, sig())).rejects.toBeInstanceOf(GoneError);
  });
});

describe('shopify', () => {
  const json = 'https://store.example.com/products/cold-brew-kit.json';
  it('reads the first variant, or ?variant=', async () => {
    const { f } = net({ [json]: { body: fx('shopify-product.json') } });
    const u = new URL('https://store.example.com/products/cold-brew-kit');
    expect((await pickAdapter(u)).name).toBe('shopify');
    const a = await extract(u, f, sig());
    expect(a).toMatchObject({ title: 'Cold Brew Kit', brand: 'Bean Co', gtin: '0123456789012', priceCents: 2400, listPriceCents: 3000, inStock: true, externalId: '7654321:111' });
    const b = await extract(new URL(u.href + '?variant=222'), f, sig());
    expect(b).toMatchObject({ priceCents: 3950, listPriceCents: null, inStock: false, gtin: null, externalId: '7654321:222' });
  });

  it('falls back to JSON-LD when the .json is not a Shopify product', async () => {
    const u = new URL('https://shop.example.com/products/trail-runner-2');
    const { f } = net({ [u.href]: { body: fx('product-jsonld.html') } });
    expect((await extract(u, f, sig())).title).toBe('Acme Trail Runner 2');
  });
});

describe('bestbuy', () => {
  const page = new URL('https://www.bestbuy.com/site/sony-wh1000xm5/6535447.p?skuId=6535447&irclickid=x');
  const api = (k: string) => `https://api.bestbuy.com/v1/products/6535447.json?show=sku,name,manufacturer,regularPrice,salePrice,onlineAvailability,upc,modelNumber,image,categoryPath.name&apiKey=${k}`;

  it('is disabled without a key (falls to jsonld)', async () => {
    expect((await pickAdapter(page)).name).toBe('jsonld');
  });

  it('uses the official API by SKU when the key is set', async () => {
    process.env.BESTBUY_API_KEY = 'k3y';
    const { f } = net({ [api('k3y')]: { body: fx('bestbuy-product.json') } });
    expect((await pickAdapter(page)).name).toBe('bestbuy');
    expect(await extract(page, f, sig())).toMatchObject({
      title: expect.stringContaining('WH-1000XM5'), brand: 'Sony', category: 'Headphones', gtin: '027242923782', model: 'WH1000XM5/B',
      externalId: '6535447', priceCents: 32999, listPriceCents: 39999, inStock: true,
    });
  });

  it('never puts the key in an error message', async () => {
    process.env.BESTBUY_API_KEY = 'k3y';
    const { f } = net({ [api('k3y')]: { status: 500, body: '' } });
    const err = await extract(page, f, sig()).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('k3y');
  });
});

describe('ebay', () => {
  const item = new URL('https://www.ebay.com/itm/123456789012?hash=item1&mkcid=1');
  const tokenUrl = 'https://api.ebay.com/identity/v1/oauth2/token';
  const itemUrl = 'https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=123456789012';
  const env = () => {
    process.env.EBAY_CLIENT_ID = 'id';
    process.env.EBAY_CLIENT_SECRET = 'sec';
  };

  it('is disabled without credentials', async () => {
    expect((await pickAdapter(item)).name).toBe('jsonld');
  });

  it('fetches a new fixed-price item with a bearer token', async () => {
    env();
    const n = net({ [tokenUrl]: { body: fx('ebay-token.json') }, [itemUrl]: { body: fx('ebay-item.json') } });
    expect((await pickAdapter(item)).name).toBe('ebay');
    expect(await extract(item, n.f, sig())).toMatchObject({ title: 'Brand New Widget 3000 Sealed', priceCents: 4999, listPriceCents: 7999, inStock: true, externalId: '123456789012', gtin: '0123456789012', category: 'Gadgets' });
    expect(n.calls.find((c) => c.url === itemUrl)?.headers?.authorization).toBe('Bearer v^1.1#fixture-token');
    expect(n.calls.some((c) => /campid|mkcid/.test(c.url))).toBe(false);
  });

  it.each(['ebay-item-used.json', 'ebay-item-auction.json'])('rejects %s as unsupported (gone)', async (file) => {
    env();
    const n = net({ [tokenUrl]: { body: fx('ebay-token.json') }, [itemUrl]: { body: fx(file) } });
    await expect(extract(item, n.f, sig())).rejects.toBeInstanceOf(GoneError);
  });
});
