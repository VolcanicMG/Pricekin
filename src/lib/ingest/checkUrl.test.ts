import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '@/lib/db';
import type { SafeFetch } from '@/lib/types';
import { extract } from './adapters';
import type { Extracted } from './adapters/types';
import { __clearCheckCache, checkProductUrl } from './checkUrl';
import { ingestDeps } from './deps';
import { createPoliteFetch } from './politeFetch';

afterAll(() => pool.end());
const real = ingestDeps.extract;
beforeEach(() => {
  ingestDeps.extract = real;
  __clearCheckCache();
});
const sig = new AbortController().signal;
const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'Widget', brand: null, category: null, gtin: null, model: null, externalId: null,
  priceCents: 1999, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});

describe('checkProductUrl (v0.17)', () => {
  it.each([
    ['https://bit.ly/abc', 'redirect_link'],
    ['https://amzn.to/xyz', 'redirect_link'],
    ['https://www.google.com/url?q=https://shop.example.com/p', 'redirect_link'],
    ['http://127.0.0.1/p', 'bad_url'],
    ['http://10.0.0.5/p', 'bad_url'],
    ['http://[::1]/p', 'bad_url'],
    ['https://localhost/p', 'bad_url'],
    ['https://printer.local/p', 'bad_url'],
    ['https://shop.example.com:8443/p', 'bad_url'],
    ['https://user:pw@shop.example.com/p', 'bad_url'],
    ['ftp://shop.example.com/p', 'bad_url'],
    ['not a url', 'bad_url'],
  ])('refuses %s (%s) without fetching', async (url, code) => {
    const spy = vi.fn(async () => ex());
    ingestDeps.extract = spy;
    await expect(checkProductUrl(url, sig)).rejects.toMatchObject({ code });
    expect(spy).not.toHaveBeenCalled();
  });

  it('respects robots.txt (blocked) and never fetches the page', async () => {
    const robots = readFileSync(new URL('./adapters/fixtures/robots-disallow.txt', import.meta.url), 'utf8');
    const calls: string[] = [];
    const safe: SafeFetch = async (url) => {
      calls.push(url);
      return url.endsWith('/robots.txt') ? new Response(robots) : new Response('<html></html>');
    };
    const polite = createPoliteFetch(safe, { hostIntervalMs: 0 });
    ingestDeps.extract = (u, s) => extract(u, polite, s);
    await expect(checkProductUrl('https://robots.example.com/cart/widget', sig)).rejects.toMatchObject({ code: 'blocked' });
    expect(calls).toEqual(['https://robots.example.com/robots.txt']);
  });

  it('a page landing on an affiliate-tagged URL or redirector is refused', async () => {
    ingestDeps.extract = async () => ex({ finalUrl: 'https://www.amazon.com/dp/B000000001?tag=someone-20' });
    await expect(checkProductUrl('https://shop.example.com/p/1', sig)).rejects.toMatchObject({ code: 'redirect_link' });
    ingestDeps.extract = async () => ex({ finalUrl: 'https://bit.ly/zzz' });
    await expect(checkProductUrl('https://shop.example.com/p/2', sig)).rejects.toMatchObject({ code: 'redirect_link' });
  });

  it('returns cleaned, verified fields and caches briefly', async () => {
    const spy = vi.fn(async () => ex({ title: ' Nice‮ Widget ', externalId: 'B0ABCDEFGH', imageUrl: 'javascript:alert(1)' }));
    ingestDeps.extract = spy;
    const a = await checkProductUrl('https://shop.example.com/p/3?utm_source=ai&gclid=1', sig);
    expect(a).toMatchObject({ url: 'https://shop.example.com/p/3', title: 'Nice Widget', priceCents: 1999, inStock: true, retailer: 'shop.example.com', imageUrl: null });
    await checkProductUrl('https://shop.example.com/p/3', sig);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
