// v0.21 web product search: which search-result URLs look like product pages, and which may render as links.
// Pure (no server-only): the UI imports `linkableWebUrl` and `displayWebUrl` too.
import { amazonAsin, cleanUrl, hasAffiliateParams, isRedirectLink, retailerOf } from '@/lib/ingest/cleanUrl';

/** Most product candidates kept from one search. */
export const MAX_WEB_CANDIDATES = 12;

const AMAZON_STORES = new Set(['amazon.com', 'amazon.ca', 'amazon.co.uk', 'amazon.com.au']);
/** Major retailers whose search-found product URLs may be links without a page check (v0.21 R1 exception). */
export const LINKABLE_RETAILERS: ReadonlySet<string> = new Set(['walmart.com', 'target.com', 'bestbuy.com', ...AMAZON_STORES]);

// path segments that mark a listing, editorial or search page rather than one product
const NOT_PRODUCT = new Set([
  'search', 's', 'category', 'categories', 'browse', 'blog', 'blogs', 'news', 'review', 'reviews',
  'product-reviews', 'compare', 'deals', 'guide', 'guides', 'article', 'articles', 'forum', 'forums', 'community',
  'questions', 'answers', 'help', 'tag', 'tags',
]);
// p/product/products/item, plus Lowe's /pd/, eBay /itm/, Etsy /listing/
const GENERIC_MARKER = new Set(['p', 'product', 'products', 'item', 'pd', 'itm', 'listing']);
// editorial and review sites: their /product/ pages review things, they don't sell them
const EDITORIAL = ['substack.com', 'medium.com', 'soundguys.com', 'rtings.com', 'nytimes.com', 'cnet.com', 'techradar.com',
  'tomsguide.com', 'pcmag.com', 'theverge.com', 'engadget.com', 'wired.com', 'consumerreports.org', 'reddit.com',
  'youtube.com', 'wikipedia.org', 'bestreviews.com', 'whathifi.com', 'gearpatrol.com', 'outdoorgearlab.com'];
const editorial = (host: string) => EDITORIAL.some((d) => host === d || host.endsWith(`.${d}`));

/**
 * The store + product key of a product page URL, else null (not a product page). Known stores need their own id:
 * Walmart `/ip/[slug/]<id>`, Target `/-/A-<tcin>`, Best Buy `<sku>.p` / `?skuId=` / `/sku/<id>` / `/product/<slug>/<code>`,
 * Amazon `/dp/<ASIN>` (amazon.com/.ca/.co.uk/.com.au only). Any other store: a `/p/`, `/product/`, `/products/`
 * (Shopify, also under `/collections/…`) or `/item/` path whose earlier segments aren't category/search/review/blog-like.
 * @param u A cleaned http(s) URL.
 */
export function productKey(u: URL): string | null {
  const retailer = retailerOf(u.href);
  const path = u.pathname;
  if (retailer === 'walmart.com') {
    const id = /^\/ip\/(?:[^/]+\/)?(\d{4,})\/?$/.exec(path)?.[1];
    return id ? `walmart.com:${id}` : null;
  }
  if (retailer === 'target.com') {
    const id = /^\/p\/(?:[^/]+\/)?-\/A-(\d{4,})\/?$/.exec(path)?.[1];
    return id ? `target.com:${id}` : null;
  }
  if (retailer === 'bestbuy.com') {
    const sku = u.searchParams.get('skuId');
    const id = /^\/site\/(?:[^/]+\/)?(\d{4,})\.p$/.exec(path)?.[1]
      ?? /^\/site\/sku\/(\d{4,})\/?$/.exec(path)?.[1]
      ?? /^\/product\/[^/]+\/([A-Z0-9]{8,12})\/?$/i.exec(path)?.[1]?.toUpperCase();
    // a path id and a query id that disagree name two products
    if (id && sku && sku !== id) return null;
    return id ? `bestbuy.com:${id}` : null;
  }
  if (/(^|\.)amazon\./.test(retailer) || retailer === 'amzn.com') {
    const asin = AMAZON_STORES.has(retailer) ? amazonAsin(u.href) : null;
    return asin ? `${retailer}:${asin}` : null;
  }
  const segs = path.split('/').filter(Boolean).map((s) => s.toLowerCase());
  const at = segs.findIndex((s) => GENERIC_MARKER.has(s));
  if (at < 0 || at === segs.length - 1) return null;
  if (segs.slice(0, at).some((s) => NOT_PRODUCT.has(s) || s.includes('search'))) return null;
  if (segs.slice(at + 1).some((s) => NOT_PRODUCT.has(s))) return null;
  return `${retailer}:${segs.slice(at + 1).join('/')}`;
}

/** A search result that passed the product filter: its cleaned URL, retailer and dedupe key. */
export type WebCandidate = { url: string; retailer: string; key: string; title: string };

/**
 * R1 + product filter for untrusted search results, in result order: http(s) on the default port with a dotted,
 * non-IP host; never a shortener/redirector or a URL carrying affiliate params (refused, not stripped); `cleanUrl`
 * must not move it to another store; must be a product page (`productKey`); deduped by store + product id;
 * at most `MAX_WEB_CANDIDATES`.
 */
export function filterProductHits(hits: { url: string; title: string }[]): WebCandidate[] {
  const out: WebCandidate[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    if (out.length >= MAX_WEB_CANDIDATES) break;
    let u: URL;
    try {
      const raw = new URL(h.url);
      if ((raw.protocol !== 'https:' && raw.protocol !== 'http:') || raw.port || raw.username || raw.password) continue;
      const host = raw.hostname.replace(/\.$/, '');
      if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) continue;
      if (isRedirectLink(raw.href) || hasAffiliateParams(raw.href) || editorial(host.toLowerCase())) continue;
      u = new URL(cleanUrl(raw.href).url);
      if (isRedirectLink(u.href) || retailerOf(u.href) !== retailerOf(raw.href)) continue;
    } catch {
      continue;
    }
    const key = productKey(u);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ url: u.href, retailer: retailerOf(u.href), key, title: h.title });
  }
  return out;
}

/**
 * v0.21 R1 exception: the link a search-found URL nobody checked may render as. Never the search URL itself (any query
 * param could be a tracker): a URL rebuilt from the product id on an allow-listed major retailer, so nothing else survives:
 * `https://www.walmart.com/ip/<id>`, `https://www.target.com/p/-/A-<tcin>`, `https://www.bestbuy.com/site/<sku>.p?skuId=<sku>`,
 * `https://www.amazon.<tld>/dp/<ASIN>` (amazon.com/.ca/.co.uk/.com.au). The input must be on that store's own host (or
 * `www.`), default port, no redirector or affiliate params. Rendered with `rel="noopener noreferrer nofollow"`; also the URL
 * "Add to wishlist" / "Use this link" save for an unchecked result.
 * @returns The rebuilt URL, or null (show the result as plain text, with no save action).
 */
export function linkableWebUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.port || u.username || u.password) return null;
    const retailer = retailerOf(u.href);
    const host = u.hostname.toLowerCase();
    if (!LINKABLE_RETAILERS.has(retailer) || (host !== retailer && host !== `www.${retailer}`)) return null;
    if (isRedirectLink(u.href) || hasAffiliateParams(u.href)) return null;
    const id = productKey(new URL(cleanUrl(u.href).url))?.slice(retailer.length + 1);
    if (!id) return null;
    if (retailer === 'walmart.com') return `https://www.walmart.com/ip/${id}`;
    if (retailer === 'target.com') return `https://www.target.com/p/-/A-${id}`;
    // Best Buy's newer /product/<slug>/<code> URLs have no sku to rebuild from
    if (retailer === 'bestbuy.com') return /^\d+$/.test(id) ? `https://www.bestbuy.com/site/${id}.p?skuId=${id}` : null;
    return `https://www.${retailer}/dp/${id}`;
  } catch {
    return null;
  }
}

/** Plain-text form of an unchecked URL: host + path (no scheme, query or fragment), capped. */
export function displayWebUrl(url: string, max = 120): string {
  try {
    const u = new URL(url);
    const s = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  } catch {
    return '';
  }
}
