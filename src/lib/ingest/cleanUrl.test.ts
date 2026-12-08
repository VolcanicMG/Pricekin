import { describe, expect, it } from 'vitest';
import { amazonAsin, amazonHopRefused, amazonProductUrl, amazonReadable, amazonUnread, camelUrlFor, cleanUrl, hasAffiliateParams, isAmazonHost, isRedirectLink, retailerOf, storeNameOf, vouchedUrl } from './cleanUrl';

const T = 'https://www.target.com/p/widget/-/A-123?color=red';

describe('cleanUrl params', () => {
  it('strips Amazon tag/linkCode/ascsubtag and ref path', () => {
    const r = cleanUrl('https://www.amazon.com/Widget/dp/B0ABC12345/ref=sr_1_1?tag=blog-20&linkCode=ll1&ascsubtag=x&th=1&keywords=a');
    expect(r).toEqual({ url: 'https://www.amazon.com/Widget/dp/B0ABC12345?th=1&keywords=a', stripped: true });
  });
  it('strips eBay campaign params', () => {
    const r = cleanUrl('https://www.ebay.com/itm/1234567890?hash=item1&mkcid=1&mkrid=711-53200-19255-0&campid=5338&mkevt=1&toolid=10001&customid=z');
    expect(r.url).toBe('https://www.ebay.com/itm/1234567890?hash=item1');
    expect(r.stripped).toBe(true);
  });
  it('strips click ids and utm_*, keeps real params, drops fragment', () => {
    const r = cleanUrl('https://shop.example.com/p?id=7&irclickid=a&awc=b&cjevent=c&sscid=d&utm_source=x&UTM_Medium=y&gclid=g&fbclid=f#reviews');
    expect(r).toEqual({ url: 'https://shop.example.com/p?id=7', stripped: true });
  });
  it('does not strip a generic "tag" param off Amazon', () => {
    expect(cleanUrl('https://shop.example.com/p?tag=red')).toEqual({ url: 'https://shop.example.com/p?tag=red', stripped: false });
  });
  it('leaves a clean URL alone', () => {
    expect(cleanUrl('https://www.bestbuy.com/site/x/123.p?skuId=123')).toEqual({ url: 'https://www.bestbuy.com/site/x/123.p?skuId=123', stripped: false });
  });
  it('throws bad_request on garbage, non-http(s) and credentials', () => {
    for (const bad of ['not a url', 'ftp://x.com/a', 'javascript:alert(1)', 'https://u:p@x.com/a']) {
      expect(() => cleanUrl(bad), bad).toThrow(expect.objectContaining({ code: 'bad_request' }));
    }
  });
});

describe('cleanUrl redirectors', () => {
  const enc = encodeURIComponent;
  it.each([
    ['linksynergy', `https://click.linksynergy.com/deeplink?id=abc&mid=1&murl=${enc(T)}`],
    ['redirectingat', `https://go.redirectingat.com/?id=1X&url=${enc(T)}&sref=blog`],
    ['awin', `https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued=${enc(T)}`],
    ['cj anrdoezrs url=', `https://www.anrdoezrs.net/click-1-2?url=${enc(T)}`],
    ['cj dpbolvw path', `https://www.dpbolvw.net/links/1/type/dlg/sid/s/${T}`],
    ['cj jdoqocy', `https://www.jdoqocy.com/click-1-2?url=${enc(T)}`],
    ['cj kqzyfj', `https://www.kqzyfj.com/click-1-2?url=${enc(T)}`],
    ['cj tkqlhce', `https://www.tkqlhce.com/click-1-2?url=${enc(T)}`],
    ['shareasale no scheme', `https://www.shareasale.com/r.cfm?b=1&u=2&m=3&urllink=${enc('www.target.com/p/widget/-/A-123?color=red')}`],
    ['amazon gp/redirect', `https://www.amazon.com/gp/redirect.html?location=${enc(T)}&tag=x-20`],
  ])('unwraps %s', (_n, link) => {
    expect(cleanUrl(link)).toEqual({ url: T, stripped: true });
  });
  it('unwraps nested redirectors and strips the target params', () => {
    const inner = `https://www.awin1.com/cread.php?ued=${enc(T + '&utm_source=a')}`;
    expect(cleanUrl(`https://click.linksynergy.com/deeplink?murl=${enc(inner)}`).url).toBe(T);
  });
  it('is recursion-limited', () => {
    let u = T;
    for (let i = 0; i < 6; i++) u = `https://click.linksynergy.com/deeplink?murl=${enc(u)}`;
    expect(cleanUrl(u).url).toContain('linksynergy');
  });
  it('does not unwrap when the target is missing or not http(s)', () => {
    expect(cleanUrl('https://click.linksynergy.com/deeplink?id=abc').url).toBe('https://click.linksynergy.com/deeplink?id=abc');
    expect(cleanUrl(`https://click.linksynergy.com/deeplink?murl=${enc('javascript:alert(1)')}`).stripped).toBe(false);
  });
});

describe('retailerOf', () => {
  it.each([
    ['https://www.bestbuy.com/x', 'bestbuy.com'],
    ['https://WWW.EBAY.com/itm/1', 'ebay.com'],
    ['https://shop.example.com/p', 'shop.example.com'],
    ['https://www.amazon.co.uk/dp/1', 'amazon.co.uk'],
    ['https://foo.myshopify.com/products/a', 'foo.myshopify.com'],
    ['http://127.0.0.1/x', '127.0.0.1'],
  ])('%s', (u, r) => expect(retailerOf(u)).toBe(r));

  it('R-1: stores on a shared platform are distinct retailers', () => {
    expect(retailerOf('https://evil.square.site/p/1')).not.toBe(retailerOf('https://victim.square.site/p/1'));
    expect(retailerOf('https://a.co.kr/p')).not.toBe(retailerOf('https://b.co.kr/p'));
  });
});

describe('F: retailer alias prefixes', () => {
  it('L2-F: strips exactly one www./m./smile. prefix', () => {
    expect(retailerOf('https://smile.amazon.com/dp/1')).toBe('amazon.com');
    expect(retailerOf('https://m.target.com/p')).toBe('target.com');
    expect(retailerOf('https://www.m.x.com/p')).toBe('m.x.com');
    expect(retailerOf('https://m.www.x.com/p')).toBe('www.x.com');
    expect(retailerOf('https://shop.x.com/p')).toBe('shop.x.com');
    expect(retailerOf('https://evil.square.site/p')).not.toBe(retailerOf('https://victim.square.site/p'));
  });
});

describe('R1 v0.15: redirector / affiliate / vouched-link predicates', () => {
  it('isRedirectLink covers shorteners, social/affiliate click-trackers and an uppercase awin path', () => {
    for (const u of [
      'https://l.facebook.com/l.php?u=https%3A%2F%2Fshop.example%2Fp', 'https://lm.facebook.com/l.php?u=x', 'https://goto.walmart.com/c/1/2/3',
      'https://abc.7tiv.net/c/1', 'https://howl.me/abc', 'https://shop-links.co/123', 'https://linktr.ee/someone',
      'https://www.awin1.com/CREAD.PHP?awinmid=1', 'https://amzn.to/x', 'https://www.google.com/url?q=x',
    ]) expect(isRedirectLink(u), u).toBe(true);
    for (const u of ['https://www.facebook.com/l.php', 'https://l.facebook.com/other', 'https://www.walmart.com/ip/1', T]) expect(isRedirectLink(u), u).toBe(false);
  });

  it('hasAffiliateParams covers the widened affiliate keys, not utm alone', () => {
    for (const k of ['wmlspartner', 'affiliates_ad_id', 'aff_sub', 'subid', 'clickref', 'irclickid']) {
      expect(hasAffiliateParams(`https://shop.example/p?${k}=1`), k).toBe(true);
    }
    expect(hasAffiliateParams('https://www.amazon.com/dp/B0ABC12345?tag=x-20')).toBe(true);
    expect(hasAffiliateParams('https://shop.example/p?tag=x&utm_source=y')).toBe(false);
  });

  it('v0.21: strips Target/Walmart affiliate ids (flagged) and Bing/Target/Walmart click trackers (not flagged)', () => {
    expect(cleanUrl('https://www.target.com/p/x/-/A-81234567?clkid=a&afid=b&lnm=c&ref=keep').url).toBe('https://www.target.com/p/x/-/A-81234567?ref=keep');
    expect(cleanUrl('https://www.walmart.com/ip/x/123456?sourceid=imp_1&veh=aff').url).toBe('https://www.walmart.com/ip/x/123456');
    expect(cleanUrl('https://www.kohls.com/product/prd-1/x.jsp?msockid=abc').url).toBe('https://www.kohls.com/product/prd-1/x.jsp');
    for (const k of ['afid', 'clkid', 'veh']) expect(hasAffiliateParams(`https://shop.example/p?${k}=1`), k).toBe(true);
    for (const k of ['msockid', 'lnm', 'sourceid']) expect(hasAffiliateParams(`https://shop.example/p?${k}=1`), k).toBe(false);
  });

  it('v0.21: camelcamelcamel per Amazon store, none for stores it does not cover; isAmazonHost', () => {
    expect(camelUrlFor('https://www.amazon.com/dp/B09XS7JWHH')).toBe('https://camelcamelcamel.com/product/B09XS7JWHH');
    expect(camelUrlFor('https://www.amazon.ca/dp/B09XS7JWHH')).toBe('https://ca.camelcamelcamel.com/product/B09XS7JWHH');
    expect(camelUrlFor('https://www.amazon.co.uk/x/dp/B09XS7JWHH')).toBe('https://uk.camelcamelcamel.com/product/B09XS7JWHH');
    expect(camelUrlFor('https://www.amazon.in/dp/B09XS7JWHH')).toBeNull();
    for (const h of ['www.amazon.com', 'amazon.co.uk', 'amzn.to', 'smile.amazon.com']) expect(isAmazonHost(h), h).toBe(true);
    for (const h of ['m.media-amazon.com', 'notamazon.com', 'amazon.com.evil.example']) expect(isAmazonHost(h), h).toBe(false);
  });

  it('awin unwrap matches the path case-insensitively', () => {
    expect(cleanUrl(`https://www.awin1.com/CREAD.PHP?awinmid=1&ued=${encodeURIComponent(T)}`).url).toBe(T);
  });

  it('vouchedUrl: only a checked (priced) listing that is not gone/blocked exposes its URL', () => {
    const url = 'https://shop.example/p';
    expect(vouchedUrl({ url, status: 'ok', hasPrice: true })).toBe(url);
    expect(vouchedUrl({ url, status: 'error', hasPrice: true })).toBe(url);
    expect(vouchedUrl({ url, status: 'ok', hasPrice: false })).toBeNull();
    expect(vouchedUrl({ url, status: 'gone', hasPrice: true })).toBeNull();
    expect(vouchedUrl({ url, status: 'blocked', hasPrice: true })).toBeNull();
  });
});

describe('v0.18 amazonAsin', () => {
  it('recognises /dp/, /gp/product/, /gp/aw/d/ on amazon.* and amzn.com, anchored', () => {
    expect(amazonAsin('https://www.amazon.com/Thing/dp/B0FLYDJHB4?psc=1')).toBe('B0FLYDJHB4');
    expect(amazonAsin('https://www.amazon.co.uk/gp/product/b0flydjhb4')).toBe('B0FLYDJHB4');
    expect(amazonAsin('https://www.amazon.de/gp/aw/d/B0FLYDJHB4/')).toBe('B0FLYDJHB4');
    expect(amazonAsin('https://amzn.com/dp/B0FLYDJHB4')).toBe('B0FLYDJHB4');
    expect(amazonAsin('https://www.amzn.com/dp/B0FLYDJHB4')).toBe('B0FLYDJHB4');
    expect(amazonAsin('https://amazon.com.evil.example/dp/B0FLYDJHB4')).toBeNull();
    expect(amazonAsin('https://notamzn.com/dp/B0FLYDJHB4')).toBeNull();
    expect(amazonAsin('https://www.amazon.com/s?k=tv')).toBeNull();
    expect(amazonAsin('not a url')).toBeNull();
  });
});

describe('v0.22 Amazon product pages', () => {
  it('amazonProductUrl: canonical /dp/<ASIN> on a read store only', () => {
    expect(amazonProductUrl('https://www.amazon.com/Thing/dp/B0FLYDJHB4?psc=1&tag=x-20')).toBe('https://www.amazon.com/dp/B0FLYDJHB4');
    expect(amazonProductUrl('https://smile.amazon.co.uk/gp/product/b0flydjhb4')).toBe('https://www.amazon.co.uk/dp/B0FLYDJHB4');
    expect(amazonProductUrl('https://amazon.de/gp/aw/d/B0FLYDJHB4/')).toBe('https://www.amazon.de/dp/B0FLYDJHB4');
    for (const u of ['https://www.amazon.co.jp/dp/B0FLYDJHB4', 'https://amzn.com/dp/B0FLYDJHB4', 'https://www.amazon.com/s?k=tv', 'https://foo.amazon.com/dp/B0FLYDJHB4', 'https://amazon.com.evil.example/dp/B0FLYDJHB4', 'x']) {
      expect(amazonProductUrl(u), u).toBeNull();
    }
  });

  it('R1: the canonical URL of a pasted Amazon link never carries a tag', () => {
    const { url, stripped } = cleanUrl('https://www.amazon.com/Echo/dp/B09B8V1LZ3/ref=sr_1_1?tag=blog-20&linkCode=ll1');
    expect(stripped).toBe(true);
    expect(amazonProductUrl(url)).toBe('https://www.amazon.com/dp/B09B8V1LZ3');
    expect(hasAffiliateParams(amazonProductUrl(url)!)).toBe(false);
  });

  it('amazonHopRefused: any Amazon path but a /dp/ product page (and only on read stores); other hosts pass', () => {
    const r = (u: string) => amazonHopRefused(new URL(u));
    for (const u of ['https://www.amazon.com/dp/B0FLYDJHB4', 'https://amazon.com/Slug/dp/B0FLYDJHB4/?th=1', 'https://www.amazon.co.uk/dp/B0FLYDJHB4']) expect(r(u), u).toBe(false);
    for (const u of [
      'https://www.amazon.com/robots.txt', 'https://www.amazon.com/gp/product/B0FLYDJHB4', 'https://www.amazon.com/dp/shipping/B0FLYDJHB4',
      'https://www.amazon.com/dp/product-availability/B0FLYDJHB4', 'https://www.amazon.com/ap/signin', 'https://www.amazon.co.jp/dp/B0FLYDJHB4',
      'https://amzn.to/3abc', 'https://m.amazon.com/dp/B0FLYDJHB4',
    ]) expect(r(u), u).toBe(true);
    expect(r('https://m.media-amazon.com/images/I/x.jpg')).toBe(false);
  });

  it('review: amazonReadable / amazonUnread follow the instance currency', () => {
    expect(amazonReadable('https://www.amazon.com/dp/B0FLYDJHB4', 'USD')).toBe(true);
    expect(amazonReadable('https://www.amazon.co.uk/dp/B0FLYDJHB4', 'USD')).toBe(false);
    expect(amazonReadable('https://www.amazon.de/dp/B0FLYDJHB4', 'EUR')).toBe(true);
    expect(amazonUnread('https://www.amazon.co.uk/dp/B0FLYDJHB4', 'USD')).toBe(true);
    expect(amazonUnread('https://www.amazon.com/s?k=x', 'USD')).toBe(true);
    expect(amazonUnread('https://www.amazon.com/dp/B0FLYDJHB4', 'USD')).toBe(false);
    expect(amazonUnread('https://shop.example/p', 'USD')).toBe(false);
    expect(amazonUnread('not a url', 'USD')).toBe(false);
  });
});

describe('v0.30 storeNameOf (item form "Where")', () => {
  it('reduces a link to its store domain without fetching', () => {
    expect(storeNameOf('https://us.shop.xreal.com/products/xreal-1s')).toBe('xreal.com');
    // v0.31: shops on a hosted platform stay distinct
    expect(storeNameOf('https://acme.myshopify.com/products/x')).toBe('acme.myshopify.com');
    expect(storeNameOf('https://other.myshopify.com/products/x')).toBe('other.myshopify.com');
    expect(storeNameOf('https://www.etsy.com/listing/1')).toBe('etsy.com');
    expect(storeNameOf('https://www.amazon.com/dp/B0ABCDEFGH')).toBe('amazon.com');
    expect(storeNameOf('https://amazon.com/')).toBe('amazon.com');
    expect(storeNameOf('https://www.etsy.com/listing/1')).toBe('etsy.com');
    expect(storeNameOf('https://www.amazon.co.uk/dp/B0ABCDEFGH')).toBe('amazon.co.uk');
    expect(storeNameOf('https://shop.example.com.au/x')).toBe('example.com.au');
    expect(storeNameOf('HTTPS://WWW.BestBuy.com./p')).toBe('bestbuy.com');
  });
  it('refuses what the URL validator and target checks refuse anyway', () => {
    for (const bad of ['http://192.168.1.10/x', 'http://[::1]/x', 'http://localhost:3000/x', 'http://router.local/', 'https://intranet/', 'ftp://shop.example.com/x', 'not a url', ''])
      expect([bad, storeNameOf(bad)]).toEqual([bad, null]);
  });
  it('stays within the Where field (100 chars)', () => {
    expect(storeNameOf(`https://www.${'a'.repeat(63)}.${'b'.repeat(63)}.com/`)!.length).toBeLessThanOrEqual(100);
  });
});
