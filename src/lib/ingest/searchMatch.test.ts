import { describe, expect, it } from 'vitest';
import { buildQuery, extractPrice, priceFromHits, sameProduct, searchEligible, type SearchHit } from './searchMatch';

const hit = (url: string, o: Partial<SearchHit> = {}): SearchHit => ({ url, title: '', snippets: [], ...o });

describe('sameProduct (deterministic URL matching)', () => {
  it.each([
    ['https://www.walmart.com/ip/Sony-WH-1000XM6/123456789', 'https://www.walmart.com/ip/sony-headphones-black/123456789?athbdg=L1600&utm_source=x'],
    ['https://www.walmart.com/ip/123456789', 'https://walmart.com/ip/Anything/123456789'],
    ['https://www.target.com/p/anker-737/-/A-87654321', 'https://www.target.com/p/anker-power-bank/-/A-87654321#lnk=sametab'],
    ['https://www.target.com/p/x/-/A-2222222?preselect=2222222', 'https://www.target.com/p/y/-/A-2222222'],
    ['https://www.bestbuy.com/site/a/6505727.p?skuId=6505727', 'https://www.bestbuy.com/site/b/6505727.p?skuId=6505727&intl=nosplash'],
    ['https://www.bestbuy.com/site/sony-wh/6505727.p?skuId=6505727', 'https://www.bestbuy.com/site/sony/6505727.p'],
    ['https://www.bestbuy.com/product/apple-airpods-pro/J3ZYG6LQ7P', 'https://www.bestbuy.com/product/airpods/J3ZYG6LQ7P'],
    ['https://www.amazon.com/dp/B0DXYZ1234', 'https://www.amazon.com/Sony-Headphones/dp/B0DXYZ1234/ref=sr_1_1?tag=aff-20'],
    ['https://www.costco.com/sony-headphones.product.4000212345.html', 'https://www.costco.com/sony-headphones.product.4000212345.html/'],
  ])('matches %s ~ %s', (mine, theirs) => {
    expect(sameProduct(mine, theirs)).toBe(true);
  });

  it.each([
    // lookalike / different hosts
    ['https://www.walmart.com/ip/x/123456789', 'https://walmart.com.evil.example/ip/x/123456789'],
    ['https://www.walmart.com/ip/x/123456789', 'https://evilwalmart.com/ip/x/123456789'],
    ['https://www.walmart.com/ip/x/123456789', 'https://shop.walmart.com/ip/x/123456789'],
    ['https://www.amazon.com/dp/B0DXYZ1234', 'https://www.amazon.co.uk/dp/B0DXYZ1234'],
    // right host, wrong product id
    ['https://www.walmart.com/ip/x/123456789', 'https://www.walmart.com/ip/x/123456780'],
    ['https://www.target.com/p/a/-/A-87654321', 'https://www.target.com/p/a/-/A-87654322'],
    ['https://www.bestbuy.com/site/a/6505727.p?skuId=6505727', 'https://www.bestbuy.com/site/a/6505728.p?skuId=6505728'],
    ['https://www.amazon.com/dp/B0DXYZ1234', 'https://www.amazon.com/dp/B0DXYZ9999'],
    // id-less pages on an id store, different paths elsewhere, home pages, redirectors
    ['https://www.walmart.com/ip/x/123456789', 'https://www.walmart.com/search?q=123456789'],
    ['https://shop.test/products/a', 'https://shop.test/products/b'],
    ['https://shop.test/', 'https://shop.test/'],
    ['https://www.walmart.com/ip/x/123456789', 'https://goto.walmart.com/c/1/2/3?u=https%3A%2F%2Fwww.walmart.com%2Fip%2Fx%2F123456789'],
    ['https://shop.test/products/a', 'javascript:alert(1)'],
    // v0.20 review L1: a path id and a query id that disagree never match
    ['https://www.target.com/p/x/-/A-1111111?preselect=2222222', 'https://www.target.com/p/y/-/A-3333333?preselect=2222222'],
    ['https://www.target.com/p/x/-/A-2222222', 'https://www.target.com/p/y/-/A-3333333?preselect=2222222'],
    ['https://www.bestbuy.com/site/a/6505727.p?skuId=6505727', 'https://www.bestbuy.com/site/a/6505727.p?skuId=6505728'],
    // L2: shortener/redirector refused before cleanUrl can unwrap it
    ['https://www.amazon.com/dp/B0DXYZ1234', 'https://amzn.to/3abcdEF'],
    ['https://www.walmart.com/ip/x/123456789', 'https://click.linksynergy.com/deeplink?murl=https%3A%2F%2Fwww.walmart.com%2Fip%2Fx%2F123456789'],
    ['https://shop.test/products/a', 'not a url'],
  ])('rejects %s vs %s', (mine, theirs) => {
    expect(sameProduct(mine, theirs)).toBe(false);
  });
});

describe('extractPrice (one result, clear rules)', () => {
  const p = (o: Partial<SearchHit>) => extractPrice(hit('https://shop.test/p', o), 'USD');
  it('takes a single price from title/description/extra snippets', () => {
    expect(p({ title: 'Sony WH-1000XM6 - $399.99 - Walmart.com' })).toEqual({ cents: 39_999, inStock: true });
    expect(p({ snippets: ['Free pickup today', 'Price $1,249.00'] })).toEqual({ cents: 124_900, inStock: true });
  });
  it('was/now: takes the current price', () => {
    expect(p({ snippets: ['Was $449.99 Now $379.99. Free shipping on orders over $35.'] })).toEqual({ cents: 37_999, inStock: true });
    expect(p({ snippets: ['$299.00 (reg. $349.00) — save $50.00'] })).toEqual({ cents: 29_900, inStock: true });
    expect(p({ snippets: ['List price: $499.99 · Sale price $419.99 · $10 off with card · or $35/mo'] })).toEqual({ cents: 41_999, inStock: true });
  });
  it('skips ambiguous results (several prices, ranges, "from")', () => {
    expect(p({ snippets: ['Black $399.99, Silver $419.99'] })).toBeNull();
    expect(p({ snippets: ['$19.99 - $49.99'] })).toBeNull();
    expect(p({ snippets: ['Options from $199'] })).toBeNull();
    expect(p({ snippets: ['Now $10.00 now $12.00'] })).toBeNull();
    expect(p({ snippets: ['No price here'] })).toBeNull();
  });
  it('v0.20 review M4: multi-buy, symbol-less ranges, malformed cents and unit prices are not the price', () => {
    expect(p({ snippets: ['Buy 2 for $10'] })).toBeNull();
    expect(p({ snippets: ['3/$10 on select flavors'] })).toBeNull();
    expect(p({ snippets: ['$10 - 20 depending on size'] })).toBeNull();
    expect(p({ snippets: ['$10 to 20'] })).toBeNull();
    expect(p({ snippets: ['Now $19.9'] })).toBeNull();
    expect(p({ snippets: ['$0.12/count'] })).toBeNull();
    expect(p({ snippets: ['$3.49 /oz', '$5.99/lb', '$1.00/ea', '$0.50 / ct'] })).toBeNull();
    // the real price beside a unit price still wins
    expect(p({ snippets: ['$12.99 ($0.12/count)'] })).toEqual({ cents: 1299, inStock: true });
  });
  it('same price twice is one price; sold out is out of stock', () => {
    expect(p({ title: '$59.99', snippets: ['Only $59.99. Sold out online'] })).toEqual({ cents: 5999, inStock: false });
  });
  it('a structured price in our currency wins; another currency is ignored', () => {
    expect(p({ snippets: ['$10.00 or $12.00'], price: { cents: 1099, currency: 'usd' } })).toEqual({ cents: 1099, inStock: true });
    expect(p({ snippets: ['$10.00'], price: { cents: 999, currency: 'EUR' } })).toEqual({ cents: 1000, inStock: true });
  });
  it('only the instance currency counts; markup is stripped', () => {
    expect(extractPrice(hit('https://x.test/p', { snippets: ['£25.00 or €27.00'] }), 'GBP')).toEqual({ cents: 2500, inStock: true });
    expect(extractPrice(hit('https://x.test/p', { snippets: ['£25.00'] }), 'USD')).toBeNull();
    expect(p({ snippets: ['<strong>$12.50</strong>'] })).toEqual({ cents: 1250, inStock: true });
  });
});

describe('priceFromHits (never another result’s price)', () => {
  const mine = 'https://www.walmart.com/ip/Sony/123456789';
  it('prices only the matching result', () => {
    const hits = [
      hit('https://www.walmart.com/ip/Sony-Refurb/999999999', { title: 'Sony (refurb) $199.00' }),
      hit('https://www.walmart.com/ip/Sony/123456789', { title: 'Sony WH-1000XM6 $349.00' }),
    ];
    expect(priceFromHits(mine, hits, 'USD')).toEqual({ cents: 34_900, inStock: true });
  });
  it('no match → no price, even with a priced lookalike', () => {
    expect(priceFromHits(mine, [hit('https://walmart.com.evil.example/ip/x/123456789', { title: '$1.00' }), hit('https://www.walmart.com/ip/x/1', { title: '$2.00' })], 'USD')).toBeNull();
    expect(priceFromHits(mine, [hit('https://www.walmart.com/ip/Sony/123456789', { title: 'Sony headphones' })], 'USD')).toBeNull();
  });
});

describe('buildQuery / searchEligible', () => {
  it('quotes a cleaned, capped title; falls back to the store id', () => {
    expect(buildQuery('walmart.com', 'Sony "WH-1000XM6" Headphones', null)).toBe('site:walmart.com "Sony WH-1000XM6 Headphones"');
    expect(buildQuery('amazon.com', 'B0DXYZ1234', 'B0DXYZ1234')).toBe('site:amazon.com B0DXYZ1234');
    expect(buildQuery('shop.test', 'x', null)).toBeNull();
    expect(buildQuery('shop.test', 'a'.repeat(500), null)!.length).toBeLessThan(150);
  });
  it('eligible: blocked, unsupported, and failed checks that hit a wall or found no product', () => {
    expect(searchEligible('blocked', null)).toBe(true);
    expect(searchEligible('unsupported', 'amazon')).toBe(true);
    expect(searchEligible('error', 'no_product')).toBe(true);
    expect(searchEligible('error', 'http')).toBe(false);
    expect(searchEligible('ok', null)).toBe(false);
    expect(searchEligible('gone', 'not_found')).toBe(false);
  });
});
