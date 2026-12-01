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

describe('linkableWebUrl (v0.21 R1 exception: rebuilt from the product id, never the search URL)', () => {
  it('allow-listed product URLs become a canonical URL with no query from the result', () => {
    const cases: [string, string][] = [
      ['https://www.amazon.com/Sony-WH1000XM5/dp/B09XS7JWHH/ref=sr_1_1?crid=X&keywords=sony&qid=1&sr=8-1', 'https://www.amazon.com/dp/B09XS7JWHH'],
      ['https://www.amazon.co.uk/gp/product/B09XS7JWHH?psc=1', 'https://www.amazon.co.uk/dp/B09XS7JWHH'],
      ['https://www.walmart.com/ip/LEGO-Orchid/1234567890?athbdg=L1600&from=/search', 'https://www.walmart.com/ip/1234567890'],
      ['https://www.target.com/p/lego-orchid/-/A-81234567?preselect=81234567&ref=tgt_adv&loc=x#lnk=sametab', 'https://www.target.com/p/-/A-81234567'],
      ['https://www.bestbuy.com/site/sony-wh-1000xm5/6505727.p?skuId=6505727&ref=212&loc=1', 'https://www.bestbuy.com/site/6505727.p?skuId=6505727'],
      ['http://walmart.com/ip/1234567890', 'https://www.walmart.com/ip/1234567890'],
    ];
    for (const [from, to] of cases) expect(linkableWebUrl(from), from).toBe(to);
  });

  it('trackers in the search URL never survive (Bing msockid, Target lnm, Walmart sourceid, Amazon crid/qid/sr)', () => {
    const out = linkableWebUrl('https://www.target.com/p/x/-/A-81234567?lnm=a&msockid=b&sourceid=c');
    expect(out).toBe('https://www.target.com/p/-/A-81234567');
    expect(new URL(out!).search).toBe('');
  });

  it('everything else is plain text', () => {
    for (const u of [
      'https://darntough.com/products/hiking-sock', // not on the allow-list
      'https://www.amazon.de/dp/B09XS7JWHH', // allow-list is exact
      'https://www.walmart.com:8443/ip/x/1234567890',
      'https://shop.walmart.com/ip/x/1234567890',
      'https://walmart.com.evil.example/ip/x/1234567890',
      'https://www.amazon.com/dp/B09XS7JWHH?tag=someone-20', // affiliate
      'https://www.target.com/p/x/-/A-81234567?afid=a&clkid=b',
      'https://www.walmart.com/ip/x/1234567890?veh=aff&sourceid=imp_1',
      'https://www.bestbuy.com/product/sony-wh-1000xm5/J7XSRH5CXG', // no sku to rebuild from
      'https://www.walmart.com/browse/toys/4171', // not a product page
      'https://amzn.to/3abcDEF',
      'javascript:alert(1)',
      'not a url',
    ]) expect(linkableWebUrl(u), u).toBeNull();
  });
});

describe('filter coverage: realistic product URL shapes pass (v0.21 review)', () => {
  it('Shopify, Amazon variants, Darn Tough and common stores', () => {
    const urls = [
      'https://darntough.com/products/mens-hiker-micro-crew-midweight-hiking-sock',
      'https://darntough.com/collections/mens-hike/products/mens-hiker-micro-crew-midweight-hiking-sock?variant=40123456789',
      'https://shop.example.com/products/trail-sock',
      'https://www.amazon.com/Darn-Tough-Hiker-Micro-Cushion/dp/B00ADGAUL6',
      'https://www.amazon.com/gp/product/B0CFPJYX7P',
      'https://www.amazon.com/dp/B0CFP6F89F/ref=sr_1_3',
      'https://www.amazon.com/Amazon-Kindle-Paperwhite-16GB/dp/B0CFPJYX7Q/',
      'https://www.rei.com/product/138010/darn-tough-hiker-micro-crew-cushion-socks-mens',
      'https://www.zappos.com/p/darn-tough-hiker-micro-crew/product/8749186/color/151',
      'https://www.lowes.com/pd/Instant-Pot-Duo-6-Quart/1000412345',
      'https://www.ebay.com/itm/123456789012',
      'https://www.etsy.com/listing/1234567890/wool-socks',
      'https://www.apple.com/shop/product/MQTP3AM/A/airpods-pro',
      'https://www.bhphotovideo.com/c/product/1706385-REG/sony_wh1000xm5_b.html',
      'https://www.bestbuy.com/site/amazon-kindle-paperwhite/6560411.p?skuId=6560411',
      'https://www.target.com/p/amazon-kindle-paperwhite-16gb/-/A-89480384',
    ];
    // one at a time (several share a product key and would dedupe together)
    for (const u of urls) expect(keep(u), u).toHaveLength(1);
  });

  it('editorial and review sites are dropped even with a /product/ path', () => {
    expect(keep(
      'https://www.soundguys.com/product/sony-wh-1000xm5/',
      'https://www.rtings.com/headphones/reviews/sony/wh-1000xm5',
      'https://www.nytimes.com/wirecutter/product/darn-tough-hiker/',
      'https://www.cnet.com/products/amazon-kindle-paperwhite/',
      'https://gearblog.substack.com/p/best-socks',
      'https://medium.com/@someone/p/kindle',
      'https://www.techradar.com/item/kindle',
    )).toEqual([]);
  });
});

describe('displayWebUrl', () => {
  it('is host + path, no scheme or query, capped', () => {
    expect(displayWebUrl('https://www.shop.example.com/products/x?variant=1')).toBe('shop.example.com/products/x');
    expect(displayWebUrl(`https://a.example/${'x'.repeat(300)}`).length).toBe(120);
  });
});
