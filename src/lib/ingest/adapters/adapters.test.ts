import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SafeFetch } from '@/lib/types';
import { BlockedError, GoneError } from '../errors';
import { createPoliteFetch } from '../politeFetch';
import { extract, pickAdapter } from './index';
import { toCents } from './util';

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


describe('jsonld', () => {
  it('extracts a Product from @graph, cleans text, picks the cheapest offer', async () => {
    const u = new URL('https://shop.example.com/p/trail-runner-2');
    const { f } = net({ [u.href]: { body: fx('product-jsonld.html') } });
    expect((await pickAdapter(u)).name).toBe('jsonld');
    expect(await extract(u, f, sig())).toEqual({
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

describe('R-4: foreign-currency prices are never stored as instance cents', () => {
  const page = (offer: string) =>
    `<script type="application/ld+json">{"@type":"Product","name":"Thing","offers":${offer}}</script>`;
  const run = async (html: string, currency = 'USD') => {
    const u = new URL('https://shop.example.com/p/thing');
    return extract(u, net({ [u.href]: { body: html } }).f, sig(), currency);
  };

  it('R-4: rejects a JPY offer on a USD instance', async () => {
    await expect(run(page('{"@type":"Offer","price":"15000","priceCurrency":"JPY"}'))).rejects.toThrow(/no usable/);
    await expect(run(page('{"@type":"Offer","priceSpecification":{"price":"15000","priceCurrency":"JPY"}}'))).rejects.toThrow(/no usable/);
  });
  it('R-4: accepts matching (case-insensitive) or missing currency, picks the matching offer of several', async () => {
    expect((await run(page('{"@type":"Offer","price":"19.99","priceCurrency":"usd"}'))).priceCents).toBe(1999);
    expect((await run(page('{"@type":"Offer","price":"19.99"}'))).priceCents).toBe(1999);
    expect((await run(page('[{"@type":"Offer","price":"100","priceCurrency":"JPY"},{"@type":"Offer","price":"20.00","priceCurrency":"USD"}]'))).priceCents).toBe(2000);
    expect((await run(page('{"@type":"Offer","price":"15000","priceCurrency":"JPY"}'), 'JPY')).priceCents).toBe(1500000);
  });
  it('R-4: shopify rejects an exposed foreign currency', async () => {
    const u = new URL('https://store.example.com/products/cold-brew-kit');
    const body = JSON.stringify({ product: { id: 1, title: 'x', variants: [{ id: 2, price: '24.00', currency: 'EUR' }] } });
    const f = net({ 'https://store.example.com/products/cold-brew-kit.json': { body }, [u.href]: { body: '<html></html>' } }).f;
    await expect(extract(u, f, sig(), 'USD')).rejects.toThrow();
  });
});

describe('R-7: non-positive prices are not prices', () => {
  it('R-7: toCents rejects negatives and zero', () => {
    expect(toCents('-5')).toBeNull();
    expect(toCents('$-5.00')).toBeNull();
    expect(toCents(-5)).toBeNull();
    expect(toCents('0')).toBeNull();
    expect(toCents('0.00')).toBeNull();
    expect(toCents(0)).toBeNull();
    expect(toCents('19.99')).toBe(1999);
    expect(toCents('$1,299.00')).toBe(129900);
  });
});
