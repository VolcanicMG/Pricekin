import { describe, expect, it } from 'vitest';
import { displayWebUrl, filterProductHits, linkableWebUrl, MAX_WEB_CANDIDATES } from './webFilter';

const keep = (...urls: string[]) => filterProductHits(urls.map((url) => ({ url, title: 't' }))).map((c) => c.url);

describe('filterProductHits (v0.21 product-page filter)', () => {
  it('keeps known store product pages and generic product paths', () => {
    expect(keep(
      'https://www.walmart.com/ip/LEGO-Orchid-10311/1234567890',
      'https://www.target.com/p/lego-orchid-10311/-/A-81234567',
      'https://www.bestbuy.com/site/sony-wh-1000xm5/6505727.p?skuId=6505727',
      'https://www.bestbuy.com/product/sony-wh-1000xm5/J7XYZ12345',
      'https://www.amazon.com/Sony-WH-1000XM5/dp/B09XS7JWHH',
      'https://darntough.com/products/hiking-micro-crew-midweight',
      'https://shop.example.com/collections/socks/products/trail-sock',
      'https://store.example.org/p/widget-2000',
      'https://www.example.net/product/instant-pot-duo-6qt',
      'https://www.example.net/item/kindle-paperwhite',
    )).toHaveLength(10);
  });

  it('drops category, search, review and blog pages, and store pages without a product id', () => {
    expect(keep(
      'https://www.walmart.com/browse/toys/lego/4171_4186',
      'https://www.walmart.com/search?q=lego+orchid',
      'https://www.walmart.com/reviews/product/1234567890',
      'https://www.target.com/c/lego/-/N-54xyz',
      'https://www.bestbuy.com/site/searchpage.jsp?st=sony',
      'https://www.bestbuy.com/site/reviews/sony-wh-1000xm5/6505727',
      'https://www.amazon.com/product-reviews/B09XS7JWHH',
      'https://www.amazon.com/s?k=kindle',
      'https://shop.example.com/collections/socks',
      'https://shop.example.com/blog/products/why-wool',
      'https://shop.example.com/search/product/x',
      'https://shop.example.com/products/',
      'https://www.example.com/',
      'https://news.example.com/2026/11/best-headphones',
    )).toEqual([]);
  });

  it('refuses shorteners, redirectors and affiliate-tagged URLs (R1), never unwrapping them', () => {
    expect(keep(
      'https://amzn.to/3abcDEF',
      'https://www.amazon.com/dp/B09XS7JWHH?tag=someone-20',
      'https://www.walmart.com/ip/x/1234567890?wmlspartner=abc',
      'https://click.linksynergy.com/deeplink?murl=https%3A%2F%2Fwww.walmart.com%2Fip%2Fx%2F1234567890',
      'https://goto.walmart.com/c/1/2/3?u=https://www.walmart.com/ip/x/1',
      'https://www.google.com/url?q=https://www.target.com/p/x/-/A-81234567',
    )).toEqual([]);
  });

  it('lookalike hosts are not the store: store-only paths are dropped, and nothing is keyed as the real store', () => {
    const out = filterProductHits([
      'https://walmart.com.evil.example/ip/x/1234567890',
      'https://target.com.evil.example/p/x/-/A-81234567',
      'https://amazon.com.evil.example/dp/B09XS7JWHH',
    ].map((url) => ({ url, title: 't' })));
    // a generic /p/ path on the lookalike is just another unknown store (checked like any other, never a link)
    expect(out.map((c) => [c.retailer, c.key])).toEqual([['target.com.evil.example', 'target.com.evil.example:x/-/a-81234567']]);
    expect(linkableWebUrl(out[0]!.url)).toBeNull();
    expect(keep(
      'https://walmart.com.evil.example/ip/x/1234567890',
      'https://evilwalmart.com/ip/x/1234567890',
      'https://shop.walmart.com/ip/x/1234567890',
      'https://amazon.com.evil.example/dp/B09XS7JWHH',
      'https://amazon.ev.il/dp/B09XS7JWHH',
    )).toEqual([]);
  });

  it('refuses odd ports, IP literals, credentials and non-http schemes', () => {
    expect(keep(
      'https://shop.example.com:8443/products/x',
      'https://93.184.216.34/products/x',
      'https://user:pw@shop.example.com/products/x',
      'ftp://shop.example.com/products/x',
      'https://localhost/products/x',
    )).toEqual([]);
  });

  it('cleans tracking params and dedupes by store + product id', () => {
    const out = keep(
      'https://www.walmart.com/ip/LEGO-Orchid/1234567890?utm_source=x',
      'https://www.walmart.com/ip/1234567890',
      'https://www.amazon.com/Sony/dp/B09XS7JWHH/ref=sr_1_1',
      'https://www.amazon.com/dp/B09XS7JWHH',
      'https://shop.example.com/products/trail-sock',
      'https://shop.example.com/collections/socks/products/trail-sock',
    );
    expect(out).toEqual(['https://www.walmart.com/ip/LEGO-Orchid/1234567890', 'https://www.amazon.com/Sony/dp/B09XS7JWHH', 'https://shop.example.com/products/trail-sock']);
  });

  it('keeps at most 12', () => {
    const many = Array.from({ length: 20 }, (_, i) => `https://shop${i}.example.com/products/x`);
    expect(keep(...many)).toHaveLength(MAX_WEB_CANDIDATES);
  });
});

describe('linkableWebUrl (v0.21 R1 exception for unchecked URLs)', () => {
  it('allow-listed, canonical product URLs are links', () => {
    for (const u of [
      'https://www.amazon.com/Sony/dp/B09XS7JWHH',
      'https://www.walmart.com/ip/LEGO-Orchid/1234567890',
      'https://www.target.com/p/lego-orchid/-/A-81234567',
      'https://www.bestbuy.com/site/sony-wh-1000xm5/6505727.p?skuId=6505727',
      'https://walmart.com/ip/1234567890',
    ]) expect(linkableWebUrl(u)).toBe(u);
  });

  it('everything else is plain text', () => {
    for (const u of [
      'https://darntough.com/products/hiking-sock', // not on the allow-list
      'https://www.amazon.co.uk/dp/B09XS7JWHH', // allow-list is exact
      'http://www.walmart.com/ip/x/1234567890', // not https
      'https://www.walmart.com:8443/ip/x/1234567890',
      'https://shop.walmart.com/ip/x/1234567890',
      'https://walmart.com.evil.example/ip/x/1234567890',
      'https://www.amazon.com/dp/B09XS7JWHH?tag=someone-20', // affiliate
      'https://www.amazon.com/dp/B09XS7JWHH/ref=sr_1_1', // not canonical after cleanUrl
      'https://www.walmart.com/ip/x/1234567890?utm_source=x',
      'https://www.walmart.com/ip/x/1234567890#reviews',
      'https://www.walmart.com/browse/toys/4171', // not a product page
      'https://amzn.to/3abcDEF',
      'javascript:alert(1)',
      'not a url',
    ]) expect(linkableWebUrl(u)).toBeNull();
  });
});

describe('displayWebUrl', () => {
  it('is host + path, no scheme or query, capped', () => {
    expect(displayWebUrl('https://www.shop.example.com/products/x?variant=1')).toBe('shop.example.com/products/x');
    expect(displayWebUrl(`https://a.example/${'x'.repeat(300)}`).length).toBe(120);
  });
});
