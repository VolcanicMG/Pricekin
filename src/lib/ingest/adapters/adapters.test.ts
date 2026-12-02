import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SafeFetch } from '@/lib/types';
import { BlockedError, GoneError } from '../errors';
import { createPoliteFetch } from '../politeFetch';
import { extract, pickAdapter } from './index';
import { toCents } from './util';
import { resetShopifyCurrency } from './shopify';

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
      mpn: 'ATR2',
      externalId: 'ATR2-BLK-10',
      priceCents: 129950,
      listPriceCents: 159900,
      inStock: true,
      imageUrl: 'https://shop.example.com/img/atr2-1.jpg',
      unitQty: null,
      unitKind: null,
      finalUrl: u.href,
    });
  });

  it('fails when there is no Product', async () => {
    const u = new URL('https://shop.example.com/none');
    const { f } = net({ [u.href]: { body: fx('product-nojsonld.html') } });
    await expect(extract(u, f, sig())).rejects.toThrow(/no schema.org Product/);
  });

  it('v0.19: takes the image from an ImageObject with only contentUrl (IKEA)', async () => {
    const u = new URL('https://www.ikea.com/us/en/p/tarva-6-drawer-dresser-pine-50589870/');
    const { f } = net({ [u.href]: { body: fx('product-imageobject.html') } });
    const ex = await extract(u, f, sig());
    expect(ex.imageUrl).toBe('https://www.ikea.com/us/en/images/products/tarva-6-drawer-dresser-pine__1317331_pe940674_s5.jpg');
    expect(ex.priceCents).toBe(34999);
  });

  it("v0.21: Walmart (no JSON-LD Product) reads the page's own item from __NEXT_DATA__, matched to /ip/<id>", async () => {
    const u = new URL('https://www.walmart.com/ip/LEGO-Ideas-Wallace-Gromit-Building-Set-21371/21173973025');
    const { f } = net({ [u.href]: { body: fx('walmart-nextdata.html') } });
    const ex = await extract(u, f, sig());
    expect(ex).toMatchObject({ title: 'LEGO Ideas Wallace & Gromit Building Set 21371', brand: 'LEGO', externalId: '21173973025', priceCents: 16927, inStock: true, gtin: '673419424028' });
    expect(ex.imageUrl).toMatch(/^https:\/\/i5\.walmartimages\.com\//);
    // never the carousel item, and never a page whose item id differs from the URL's
    const other = new URL('https://www.walmart.com/ip/LEGO-Creator-3-in-1-Sponsored-Set/5129928603');
    await expect(extract(other, net({ [other.href]: { body: fx('walmart-nextdata.html') } }).f, sig())).rejects.toThrow(/no schema.org Product/);
    // a foreign currency or a non-Walmart host is not read
    await expect(extract(u, f, sig(), 'CAD')).rejects.toThrow(/no schema.org Product/);
    const lookalike = new URL('https://walmart.com.evil.example/ip/x/21173973025');
    await expect(extract(lookalike, net({ [lookalike.href]: { body: fx('walmart-nextdata.html') } }).f, sig())).rejects.toThrow(/no schema.org Product/);
  });

  it('v0.21 L6: the Walmart fallback matches the item id of the final URL after redirects', async () => {
    const from = new URL('https://www.walmart.com/ip/old-listing/111111111');
    const to = 'https://www.walmart.com/ip/LEGO-Ideas-Wallace-Gromit-Building-Set-21371/21173973025';
    const safe: SafeFetch = async (url) => url === from.href
      ? new Response('', { status: 301, headers: { location: to } })
      : url === to ? new Response(fx('walmart-nextdata.html')) : new Response('nf', { status: 404 });
    const ex = await extract(from, createPoliteFetch(safe, { hostIntervalMs: 0 }), sig());
    expect(ex).toMatchObject({ externalId: '21173973025', priceCents: 16927, finalUrl: to });
  });

  it("v0.21 L2: reports the chosen offer's own url (else its seller's), resolved against the page", async () => {
    const page = (offer: string) => `<script type="application/ld+json">{"@type":"Product","name":"Hiker Sock","offers":${offer}}</script>`;
    const u = new URL('https://reviews.example/product/hiker-sock');
    const run = async (offer: string) => (await extract(u, net({ [u.href]: { body: page(offer) } }).f, sig())).offerUrl;
    expect(await run('{"price":"25.00","url":"https://www.amazon.com/dp/B00ADGAUL6"}')).toBe('https://www.amazon.com/dp/B00ADGAUL6');
    expect(await run('{"price":"25.00","seller":{"@type":"Organization","url":"https://darntough.com/"}}')).toBe('https://darntough.com/');
    expect(await run('{"price":"25.00","url":"/product/hiker-sock"}')).toBe('https://reviews.example/product/hiker-sock');
    expect(await run('{"price":"25.00"}')).toBeUndefined();
  });

  it('propagates blocked and gone', async () => {
    const u = new URL('https://shop.example.com/x');
    await expect(extract(u, net({ [u.href]: { status: 403, body: '' } }).f, sig())).rejects.toBeInstanceOf(BlockedError);
    await expect(extract(u, net({}).f, sig())).rejects.toBeInstanceOf(GoneError);
  });
});

describe('shopify', () => {
  const js = 'https://store.example.com/products/cold-brew-kit.js';
  it('L-12: reads the .js endpoint (integer cents, per-variant availability), first variant or ?variant=', async () => {
    const { f, calls } = net({ [js]: { body: fx('shopify-product-js.json') } });
    const u = new URL('https://store.example.com/products/cold-brew-kit');
    expect((await pickAdapter(u)).name).toBe('shopify');
    const a = await extract(u, f, sig());
    expect(a).toMatchObject({ title: 'Cold Brew Kit', brand: 'Bean Co', category: 'Coffee', gtin: '0123456789012', priceCents: 2400, listPriceCents: 3000, inStock: true, externalId: '7654321:111', imageUrl: 'https://cdn.shopify.com/s/files/cold-brew.jpg' });
    const b = await extract(new URL(u.href + '?variant=222'), f, sig());
    expect(b).toMatchObject({ priceCents: 3950, listPriceCents: null, inStock: false, gtin: null, externalId: '7654321:222' });
    // v0.17: finalUrl is the product page (not the .js JSON) and keeps the chosen variant
    expect(a.finalUrl).toBe('https://store.example.com/products/cold-brew-kit');
    expect(b.finalUrl).toBe('https://store.example.com/products/cold-brew-kit?variant=222');
    expect(calls.some((c) => c.url.endsWith('.json'))).toBe(false);
  });

  it('falls back to JSON-LD when the .js is not a Shopify product', async () => {
    const u = new URL('https://shop.example.com/products/trail-runner-2');
    const { f } = net({ [u.href]: { body: fx('product-jsonld.html') } });
    expect((await extract(u, f, sig())).title).toBe('Acme Trail Runner 2');
  });
});

describe('jsonld product selection', () => {
  const at = async (file: string, url: string) => {
    const u = new URL(url);
    return extract(u, net({ [u.href]: { body: fx(file) } }).f, sig());
  };

  it('L-1: walks Products in document order and prefers the one matching the page URL', async () => {
    expect((await at('multi-product.html', 'https://shop.example.com/p/speaker')).title).toBe('Main Speaker');
    expect((await at('multi-product.html', 'https://shop.example.com/p/cable')).title).toBe('Related Cable');
    // no URL match: the FIRST product with an offer, not the last
    expect((await at('multi-product.html', 'https://shop.example.com/p/unknown')).title).toBe('Related Cable');
  });

  it('L-3: takes the cheapest IN-STOCK offer, not the cheapest overall', async () => {
    const r = await at('multi-product.html', 'https://shop.example.com/p/speaker');
    expect(r).toMatchObject({ priceCents: 7900, inStock: true });
  });

  it('L-3: falls back to the cheapest overall only when nothing is in stock', async () => {
    const html = `<script type="application/ld+json">{"@type":"Product","name":"X","offers":[{"price":"30","availability":"https://schema.org/OutOfStock"},{"price":"20","availability":"https://schema.org/SoldOut"}]}</script>`;
    const u = new URL('https://shop.example.com/p/x');
    expect(await extract(u, net({ [u.href]: { body: html } }).f, sig())).toMatchObject({ priceCents: 2000, inStock: false });
  });

  it('L-10: availability is case-insensitive, scheme-agnostic, bare or an @id object', async () => {
    const stock = async (a: string) => {
      const html = `<script type="application/ld+json">{"@type":"Product","name":"X","offers":{"price":"10","availability":${a}}}</script>`;
      const u = new URL('https://shop.example.com/p/x');
      return (await extract(u, net({ [u.href]: { body: html } }).f, sig())).inStock;
    };
    expect(await stock('"https://schema.org/InStock"')).toBe(true);
    expect(await stock('"http://schema.org/instock"')).toBe(true);
    expect(await stock('"InStock"')).toBe(true);
    expect(await stock('{"@id":"https://schema.org/InStock"}')).toBe(true);
    expect(await stock('{"@id":"https://schema.org/OutOfStock"}')).toBe(false);
    expect(await stock('"https://schema.org/OutOfStock"')).toBe(false);
    expect(await stock('{"foo":"bar"}')).toBe(false);
  });

  it('L-11: descends into ProductGroup.hasVariant; prefers the variant named by the URL, else cheapest in stock', async () => {
    const byUrl = await at('product-group.html', 'https://shop.example.com/p/jacket?variant=3');
    expect(byUrl).toMatchObject({ title: 'Trail Jacket L', priceCents: 13000, externalId: 'TJ-L', brand: 'Acme' });
    const bySku = await at('product-group.html', 'https://shop.example.com/p/jacket?variant=TJ-S');
    expect(bySku.externalId).toBe('TJ-S');
    // no variant named: cheapest IN-STOCK (M is cheaper but out of stock)
    const dflt = await at('product-group.html', 'https://shop.example.com/p/jacket');
    expect(dflt).toMatchObject({ externalId: 'TJ-S', priceCents: 12000, inStock: true });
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
  it('R-4 / L2-C: shopify takes the currency from /cart.js (the product .js has none) and rejects a foreign one', async () => {
    resetShopifyCurrency();
    const body = JSON.stringify({ id: 1, title: 'x', variants: [{ id: 2, price: 2400, available: true }] });
    const u = new URL('https://store.example.com/products/cold-brew-kit');
    const routes = (cart: object) => ({
      'https://store.example.com/products/cold-brew-kit.js': { body },
      'https://store.example.com/cart.js': { body: JSON.stringify(cart) },
      [u.href]: { body: '<html></html>' },
    });
    await expect(extract(u, net(routes({ token: 't', currency: 'JPY', items: [] })).f, sig(), 'USD')).rejects.toThrow();
    resetShopifyCurrency();
    expect((await extract(u, net(routes({ token: 't', currency: 'usd', items: [] })).f, sig(), 'USD')).priceCents).toBe(2400);
    // cart.js unreachable (robots/404/garbage): accepted as before
    resetShopifyCurrency();
    expect((await extract(u, net({ 'https://store.example.com/products/cold-brew-kit.js': { body } }).f, sig(), 'USD')).priceCents).toBe(2400);
  });

  it('L2-C: the cart.js currency is cached per origin', async () => {
    resetShopifyCurrency();
    const body = JSON.stringify({ id: 1, title: 'x', variants: [{ id: 2, price: 2400 }] });
    const u = new URL('https://store.example.com/products/cold-brew-kit');
    const n = net({ 'https://store.example.com/products/cold-brew-kit.js': { body }, 'https://store.example.com/cart.js': { body: '{"currency":"USD"}' } });
    await extract(u, n.f, sig(), 'USD');
    await extract(u, n.f, sig(), 'USD');
    expect(n.calls.filter((c) => c.url.endsWith('/cart.js'))).toHaveLength(1);
  });

  it('L2-B: a ProductGroup url does not make every variant match the page (out-of-stock first variant loses)', async () => {
    const html = `<script type="application/ld+json">{"@type":"ProductGroup","name":"Jacket","url":"https://shop.example.com/p/jacket","@id":"https://shop.example.com/p/jacket",
      "hasVariant":[{"@type":"Product","name":"Jacket S","sku":"S","offers":{"price":"100","availability":"https://schema.org/OutOfStock"}},
                    {"@type":"Product","name":"Jacket M","sku":"M","offers":{"price":"120","availability":"https://schema.org/InStock"}}]}</script>`;
    const u = new URL('https://shop.example.com/p/jacket');
    const r = await extract(u, net({ [u.href]: { body: html } }).f, sig());
    expect(r).toMatchObject({ externalId: 'M', inStock: true, priceCents: 12000 });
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

  it('audit: a sub-cent price is not a $0.00 price', () => {
    expect(toCents(0.004)).toBeNull();
    expect(toCents('0.004')).toBeNull();
    expect(toCents(0.005)).toBe(1);
  });

  it('audit: shopify integer cents are capped like toCents (no int overflow at insert)', async () => {
    resetShopifyCurrency();
    const u = new URL('https://big.example.com/products/x');
    const js = (price: number) => JSON.stringify({ id: 1, title: 'X', variants: [{ id: 2, price, available: true }] });
    await expect(extract(u, net({ 'https://big.example.com/products/x.js': { body: js(3_000_000_000) } }).f, sig())).rejects.toThrow();
    resetShopifyCurrency();
    expect((await extract(u, net({ 'https://big.example.com/products/x.js': { body: js(2_000_000_000) } }).f, sig())).priceCents).toBe(2_000_000_000);
  });
});

describe('audit: JSON-LD ProductGroup amplification', () => {
  it('a group with ~40k junk keys and 200 variants parses fast (variants copy only the fields we read)', async () => {
    const g: Record<string, unknown> = { '@type': 'ProductGroup', name: 'X', brand: 'B' };
    for (let i = 0; i < 40_000; i++) g[`k${i}`] = 0;
    g.hasVariant = Array.from({ length: 200 }, (_, i) => ({ sku: `v${i}`, offers: { price: String(10 + i) } }));
    const html = `<script type="application/ld+json">${JSON.stringify(g)}</script>`;
    expect(html.length).toBeGreaterThan(400_000);
    const u = new URL('https://s.example/p');
    const f = async () => new Response(html);
    const t = performance.now();
    const r = await extract(u, f, sig());
    expect(performance.now() - t).toBeLessThan(100);
    // inherited group fields still reach the variant
    expect(r).toMatchObject({ title: 'X', brand: 'B', externalId: 'v0', priceCents: 1000 });
  });

  it('reports the URL after redirects (R1 check) and falls back to the request URL', async () => {
    const html = fx('product-jsonld.html');
    const u = new URL('https://shop.example.com/p/a');
    const moved = Object.defineProperty(new Response(html), 'url', { value: 'https://shop.example.com/p/b' });
    expect((await extract(u, async () => moved, sig())).finalUrl).toBe('https://shop.example.com/p/b');
    expect((await extract(u, async () => new Response(html), sig())).finalUrl).toBe(u.href);
  });
});
