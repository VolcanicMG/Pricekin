// v0.23 product identifiers: GTIN check digits, and what each adapter reads from its fixture.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SafeFetch } from '@/lib/types';
import { createPoliteFetch } from '../politeFetch';
import { amazonFromHtml, bylineBrand } from './amazon';
import { extract } from './index';
import { resetShopifyCurrency } from './shopify';
import { gtinKey, normalizeGtin, pickGtin } from './util';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const sig = () => new AbortController().signal;
const net = (routes: Record<string, string>) => {
  const safe: SafeFetch = async (url) => new Response(routes[url] ?? 'nf', { status: routes[url] ? 200 : 404 });
  return createPoliteFetch(safe, { hostIntervalMs: 0 });
};

describe('GTIN normalization', () => {
  it('accepts GTIN-8/12/13/14 with a valid check digit, dropping spaces and dashes', () => {
    expect(normalizeGtin('96385074')).toBe('96385074');
    expect(normalizeGtin('673419424028')).toBe('673419424028');
    expect(normalizeGtin(' 4006381-333931 ')).toBe('4006381333931');
    expect(normalizeGtin('00673419424028')).toBe('00673419424028');
    expect(normalizeGtin(673419424028)).toBe('673419424028');
  });

  it('refuses a wrong check digit, other lengths and other characters', () => {
    expect(normalizeGtin('673419424029')).toBeNull();
    expect(normalizeGtin('4006381333932')).toBeNull();
    for (const bad of ['1234567', '1234567890', '12345678901', '123456789012345', 'ABC12345', '6734/19424028', '', null, undefined, 1.5, {}]) {
      expect(normalizeGtin(bad), String(bad)).toBeNull();
    }
  });

  it('refuses placeholders (one repeated digit) and restricted-circulation numbers (store-internal)', () => {
    for (const bad of ['00000000', '000000000000', '0000000000000', '00000000000000', '11111111', '777777777777']) expect(normalizeGtin(bad), bad).toBeNull();
    // valid check digits, but GTIN-13 020-029, 040-049, 200-299 (UPC number systems 2 and 4)
    for (const bad of ['0200000000004', '0290000000005', '0400000000008', '0490000000009', '2000000000008', '2990000000002', '200000000004', '400000000008']) {
      expect(normalizeGtin(bad), bad).toBeNull();
    }
    // just outside the restricted ranges
    expect(normalizeGtin('0300000000001')).toBe('0300000000001');
  });

  it('pickGtin takes the first valid one; gtinKey makes UPC and EAN forms equal', () => {
    expect(pickGtin('673419424029', '', '4006381333931')).toBe('4006381333931');
    expect(pickGtin('nope', null)).toBeNull();
    expect(gtinKey('673419424028')).toBe(gtinKey('0673419424028'));
    expect(gtinKey('673419424028')).toBe(gtinKey('00673419424028'));
  });
});

describe('identifier extraction per adapter', () => {
  it('JSON-LD: gtin13, mpn, brand.name', async () => {
    const u = new URL('https://shop.example.com/p/trail-runner-2');
    const ex = await extract(u, net({ [u.href]: fx('product-jsonld.html') }), sig());
    expect(ex).toMatchObject({ gtin: '0123456789012', mpn: 'ATR2', brand: 'Acme' });
  });

  it('JSON-LD: any of gtin8/12/14/gtin, string or array brand, an invalid GTIN is dropped', async () => {
    const page = (p: object) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Thing 9000', offers: { price: '10.00' }, ...p })}</script>`;
    const u = new URL('https://shop.example.com/p/thing');
    const run = async (p: object) => extract(u, net({ [u.href]: page(p) }), sig());
    expect(await run({ gtin8: '96385074', brand: 'Acme' })).toMatchObject({ gtin: '96385074', brand: 'Acme' });
    expect(await run({ gtin12: '673419424028', brand: [{ name: 'LEGO' }] })).toMatchObject({ gtin: '673419424028', brand: 'LEGO' });
    expect(await run({ gtin14: '00673419424028' })).toMatchObject({ gtin: '00673419424028' });
    expect(await run({ gtin: '4006381333931', mpn: 'X-100' })).toMatchObject({ gtin: '4006381333931', mpn: 'X-100' });
    const bad = await run({ gtin13: '4006381333932' });
    expect(bad.gtin).toBeNull();
    expect(bad.mpn).toBeUndefined();
  });

  it('Shopify: variant barcode and vendor', async () => {
    resetShopifyCurrency();
    const f = net({ 'https://store.example.com/products/cold-brew-kit.js': fx('shopify-product-js.json') });
    expect(await extract(new URL('https://store.example.com/products/cold-brew-kit'), f, sig())).toMatchObject({ gtin: '0123456789012', brand: 'Bean Co' });
  });

  it('Walmart __NEXT_DATA__: upc and brand; its model is never taken as an MPN', async () => {
    const u = new URL('https://www.walmart.com/ip/LEGO-Ideas-Wallace-Gromit-Building-Set-21371/21173973025');
    const ex = await extract(u, net({ [u.href]: fx('walmart-nextdata.html') }), sig());
    expect(ex).toMatchObject({ gtin: '673419424028', brand: 'LEGO', model: 'IDEAS' });
    expect(ex.mpn).toBeUndefined();
  });

  it('Amazon: brand from #bylineInfo only (no model, no GTIN)', () => {
    const ex = amazonFromHtml(fx('amazon-dp.html'), new URL('https://www.amazon.com/dp/B09B8V1LZ3'), 'USD');
    expect(ex).toMatchObject({ brand: 'Amazon', gtin: null, model: null });
    expect(bylineBrand('<a id="bylineInfo" href="/s">Brand: Sony</a>')).toBe('Sony');
    expect(bylineBrand('<a id="bylineInfo" href="/s">Visit the Instant Pot Store</a>')).toBe('Instant Pot');
    expect(bylineBrand('<a id="bylineInfo" href="/s">Some other text</a>')).toBeNull();
    expect(bylineBrand('<p>no byline</p>')).toBeNull();
  });
});
