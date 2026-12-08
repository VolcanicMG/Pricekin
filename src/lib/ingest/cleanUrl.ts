// R1 link hygiene. Pure (no server-only): wishlist imports it too.
import { HttpError } from '@/lib/http/errors';

/** Tracking params stripped on every host (lowercase compare). */
const GLOBAL_PARAMS = new Set([
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'twclid', 'ttclid', 'yclid', 'igshid',
  'irclickid', 'irgwc', 'awc', 'cjevent', 'cjdata', 'sscid', 'mc_cid', 'mc_eid',
  'campid', 'mkcid', 'mkrid', 'mkevt', 'mksid', 'mkpid', 'toolid', 'customid',
  'ranmid', 'raneaid', 'transid', 'ranmid', 'ransiteid',
  'ascsubtag', 'linkcode', 'clickid', 'sharedid', 'afftrack', 'aff_id', 'affid', 'affiliate_id',
  'wmlspartner', 'affiliates_ad_id', 'aff_sub', 'subid', 'clickref',
  // v0.21: Target (afid, clkid) and Walmart (veh=aff) affiliate/click ids
  'afid', 'clkid', 'veh',
]);

/** v0.21: click/source trackers stripped on every host but not commission markers (Bing `msockid`, Target `lnm`, Walmart `sourceid`). */
const TRACKING_PARAMS = new Set(['msockid', 'lnm', 'sourceid']);

/** Extra params only meaningful (and safe to drop) on Amazon hosts. */
const AMAZON_PARAMS = new Set(['tag', 'linkid', 'camp', 'creative', 'creativeasin', 'ref_', 'pd_rd_i', 'pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pf_rd_p', 'pf_rd_r']);

const AMAZON_HOST = /(^|\.)amazon\.[a-z.]{2,6}$|(^|\.)amzn\.(to|com)$/;

/** Redirector host → query params that may hold the destination, tried in order. */
const REDIRECTORS: { host: RegExp; path?: RegExp; params: string[]; pathForm?: boolean }[] = [
  { host: /^click\.linksynergy\.com$/, params: ['murl'] },
  { host: /(^|\.)redirectingat\.com$/, params: ['url'] },
  { host: /(^|\.)awin1\.com$/, path: /^\/cread\.php$/i, params: ['ued'] },
  { host: /(^|\.)(anrdoezrs|dpbolvw|jdoqocy|kqzyfj|tkqlhce)\.net$|(^|\.)(jdoqocy|kqzyfj|tkqlhce|dpbolvw)\.com$/, params: ['url'], pathForm: true },
  { host: /(^|\.)shareasale\.com$/, path: /^\/r\.cfm$/, params: ['urllink'] },
  { host: /(^|\.)(sjv\.io|pxf\.io|ojrq\.net|evyy\.net|tqlkg\.com)$/, params: ['u'] },
  { host: AMAZON_HOST, path: /^\/gp\/redirect\.html$/, params: ['location'] },
];

const MAX_UNWRAP = 3;

/** Finds an http(s) destination inside a redirector URL, or null. Never fetches anything. */
function unwrapTarget(u: URL): URL | null {
  const host = u.hostname.toLowerCase();
  for (const r of REDIRECTORS) {
    if (!r.host.test(host) || (r.path && !r.path.test(u.pathname))) continue;
    const candidates = r.params.map((p) => u.searchParams.get(p));
    if (r.pathForm) {
      const m = /\/(https?:\/\/.+)$/i.exec(u.pathname + u.search);
      if (m) candidates.push(m[1]!);
    }
    for (const c of candidates) {
      if (!c) continue;
      for (const s of [c, /^https?:\/\//i.test(c) ? null : `https://${c}`]) {
        if (!s) continue;
        try {
          const t = new URL(s);
          if ((t.protocol === 'https:' || t.protocol === 'http:') && !t.username && !t.password && t.hostname.includes('.')) return t;
        } catch {
          /* not a URL */
        }
      }
    }
  }
  return null;
}

/**
 * R1: unwraps known affiliate redirectors (only when the destination is inside the URL; nothing is
 * fetched or followed), strips tracking/affiliate params and the fragment.
 * @param raw An http(s) URL without credentials.
 * @throws HttpError bad_request for unparseable, non-http(s) or credentialed URLs.
 * @returns The cleaned URL and whether anything affiliate/tracking-related was removed.
 */
export function cleanUrl(raw: string): { url: string; stripped: boolean } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError('bad_request', 400, 'expected URL');
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) {
    throw new HttpError('bad_request', 400, 'expected http(s) URL without credentials');
  }
  let stripped = false;
  for (let i = 0; i < MAX_UNWRAP; i++) {
    const t = unwrapTarget(u);
    if (!t) break;
    u = t;
    stripped = true;
  }
  const amazon = AMAZON_HOST.test(u.hostname.toLowerCase());
  for (const k of [...new Set(u.searchParams.keys())]) {
    const l = k.toLowerCase();
    if (l.startsWith('utm_') || GLOBAL_PARAMS.has(l) || TRACKING_PARAMS.has(l) || (amazon && AMAZON_PARAMS.has(l))) {
      u.searchParams.delete(k);
      stripped = true;
    }
  }
  if (amazon) {
    const p = u.pathname.replace(/\/ref=[^/?#]*/i, '');
    if (p !== u.pathname) {
      u.pathname = p;
      stripped = true;
    }
  }
  u.hash = '';
  return { url: u.href, stripped };
}

/** Link shorteners and click-trackers whose destination is not (reliably) in the URL. */
const SHORTENERS = new Set([
  'amzn.to', 'amzn.eu', 'amzn.asia', 'a.co', 'ebay.us', 'bit.ly', 't.co', 'tinyurl.com', 'goo.gl', 'ow.ly', 'buff.ly',
  'rebrand.ly', 'is.gd', 'cutt.ly', 'tiny.cc', 'shorturl.at', 'lnkd.in', 'go.skimresources.com', 'prf.hn',
  'click.linksynergy.com', 'rover.ebay.com', 'redirect.viglink.com', 'lm.facebook.com', 'goto.walmart.com', 'howl.me',
  'shop-links.co', 'linktr.ee',
]);

/** The 400/gone reason for a shortener/redirector link. */
export const REDIRECT_LINK_MESSAGE = "redirect/short links aren't supported; paste the store's own link";

/**
 * R1: true when the URL carries an affiliate/commission param (`GLOBAL_PARAMS`, or Amazon `tag`). `utm_*` alone is not one.
 * @param url An http(s) URL.
 */
export function hasAffiliateParams(url: string): boolean {
  const u = new URL(url);
  const amazon = AMAZON_HOST.test(u.hostname.toLowerCase());
  return [...u.searchParams.keys()].some((k) => GLOBAL_PARAMS.has(k.toLowerCase()) || (amazon && k.toLowerCase() === 'tag'));
}

/**
 * R1: true for a shortener/redirector link (known shortener host, `google.<tld>/url`, or any `cleanUrl` redirector
 * still wrapped). trackUrl and wishlist items refuse these: one could land on an affiliate-tagged store URL.
 * @param url A URL already passed through `cleanUrl`.
 */
export function isRedirectLink(url: string): boolean {
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (SHORTENERS.has(host)) return true;
  if (/^google\.[a-z.]{2,6}$/.test(host) && u.pathname === '/url') return true;
  if ((host === 'l.facebook.com' && u.pathname === '/l.php') || /(^|\.)7tiv\.net$/.test(host)) return true;
  return REDIRECTORS.some((r) => r.host.test(host) && (!r.path || r.path.test(u.pathname)));
}

/**
 * R1: the store URL a listing may expose as a clickable link. Only a listing that has had a successful check (a price
 * point) and isn't `gone`/`blocked`/`unsupported`: anything else may be a redirector we never vouched for. Else null (plain text).
 * @param l The listing's stored URL, status and whether it has any price point.
 */
export function vouchedUrl(l: { url: string; status: string; hasPrice: boolean }): string | null {
  return l.hasPrice && l.status !== 'gone' && l.status !== 'blocked' && l.status !== 'unsupported' ? l.url : null;
}

/**
 * The store key: the lowercase hostname minus ONE leading `www.`, `m.` or `smile.` alias prefix. Deliberately not a registrable
 * domain: stores on shared platforms (e.g. `x.square.site`, `x.myshopify.com`) must stay distinct.
 * @param url An http(s) URL.
 * @returns e.g. `bestbuy.com`, `shop.example.com`, `amazon.co.uk`; `www.m.x.com` -> `m.x.com`.
 */
export function retailerOf(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/\.$/, '').replace(/^(?:www|m|smile)\./, '');
}

// second-level labels under a country TLD that belong to the suffix (amazon.co.uk, shop.com.au)
const SLD = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'ne', 'or', 'gr']);

/**
 * v0.30: a short store name from a link, with no fetch: the registrable-looking domain (`us.shop.xreal.com` →
 * `xreal.com`, `www.etsy.com` → `etsy.com`, `amazon.co.uk` stays). Pure: the item form fills "Where" with it.
 * @returns Null for anything that isn't a public-looking http(s) host (IP literal, localhost, single label).
 */
export function storeNameOf(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const labels = host.split('.');
  if (labels.length < 2 || /^[\d.]+$|^\[|:/.test(host) || /^(localhost|local|internal|lan)$/.test(labels.at(-1)!)) return null;
  let keep = labels.length > 2 && labels.at(-1)!.length === 2 && SLD.has(labels.at(-2)!) ? 3 : 2;
  // v0.31: on a shared shop platform the shop is the subdomain (`acme.myshopify.com` ≠ `other.myshopify.com`)
  if (labels.length > keep && PLATFORMS.has(labels.slice(-keep).join('.'))) keep++;
  return labels.slice(-keep).join('.').slice(0, 100);
}

// hosted-shop platforms where every store is its own subdomain
const PLATFORMS = new Set(['myshopify.com', 'wixsite.com', 'square.site', 'bigcartel.com', 'ecwid.com', 'storenvy.com']);

const AMAZON_STORE = /(^|\.)amazon\.[a-z.]{2,6}$|^(www\.)?amzn\.com$/;
const ASIN_PATH = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Za-z0-9]{10})(?:[/?#]|$)/;
/** v0.18: `listings.retailer` of an Amazon store (`retailerOf` output). Pure: the UI imports it too. */
export const AMAZON_RETAILER = /^(amazon\.[a-z.]{2,6}|amzn\.com)$/;

/**
 * v0.18: the ASIN of an Amazon product page (`/dp/`, `/gp/product/` or `/gp/aw/d/<ASIN>` on an amazon.* or amzn.com host), else null.
 * v0.22: only those on a read store (`amazonProductUrl`) are fetched; any other Amazon listing is `unsupported`.
 * @param url Any string; a non-URL returns null.
 */
export function amazonAsin(url: string): string | null {
  try {
    const u = new URL(url);
    if (!AMAZON_STORE.test(u.hostname.toLowerCase().replace(/\.$/, ''))) return null;
    return ASIN_PATH.exec(u.pathname)?.[1]?.toUpperCase() ?? null;
  } catch {
    return null;
  }
}

/** True for an Amazon store or shortener host (amazon.*, amzn.com, amzn.to). Only `amazonProductUrl` pages are fetched (v0.22). */
export function isAmazonHost(hostname: string): boolean {
  return AMAZON_HOST.test(hostname.toLowerCase().replace(/\.$/, ''));
}

/** v0.22: Amazon stores whose product pages Pricekin reads, and the currency each prices in. */
export const AMAZON_READ_STORES: Readonly<Record<string, string>> = {
  'amazon.com': 'USD', 'amazon.ca': 'CAD', 'amazon.co.uk': 'GBP', 'amazon.com.au': 'AUD',
  'amazon.de': 'EUR', 'amazon.fr': 'EUR', 'amazon.it': 'EUR', 'amazon.es': 'EUR',
};
const AMAZON_READ_HOST = /^(?:www\.)?amazon\.(?:com|ca|co\.uk|com\.au|de|fr|it|es)$/;
const AMAZON_DP_PATH = /^\/(?:[^/]{1,200}\/)?dp\/[A-Za-z0-9]{10}\/?$/;

/**
 * v0.22: the canonical `https://www.amazon.<tld>/dp/<ASIN>` for an Amazon product URL (`/dp/`, `/gp/product/`,
 * `/gp/aw/d/`; `www.`/`m.`/`smile.` or bare host) on a store in AMAZON_READ_STORES, else null. Only these pages are ever fetched from Amazon.
 * @param url Any string; a non-URL returns null.
 */
export function amazonProductUrl(url: string): string | null {
  const asin = amazonAsin(url);
  const store = asin ? retailerOf(url) : '';
  return asin && AMAZON_READ_STORES[store] ? `https://www.${store}/dp/${asin}` : null;
}

/**
 * v0.22: true when Pricekin reads this Amazon link: a product page (`amazonProductUrl`) on the store that prices in
 * `currency` (the instance currency; the UI passes USD, as `money()` does).
 */
export function amazonReadable(url: string, currency: string): boolean {
  return amazonProductUrl(url) !== null && AMAZON_READ_STORES[retailerOf(url)] === currency;
}

/** v0.22: an Amazon link Pricekin never reads (other store or currency, not a product page). False for non-Amazon or bad URLs. */
export function amazonUnread(url: string, currency: string): boolean {
  try {
    return isAmazonHost(new URL(url).hostname) && !amazonReadable(url, currency);
  } catch {
    return false;
  }
}

/**
 * v0.22 politeFetch hop rule: true for an Amazon host unless the hop is a product page (`[/<slug>]/dp/<ASIN>` on a
 * read store, any query). Every other Amazon path is refused, including as a redirect hop.
 */
export function amazonHopRefused(u: URL): boolean {
  if (!isAmazonHost(u.hostname)) return false;
  return !AMAZON_READ_HOST.test(u.hostname.toLowerCase().replace(/\.$/, '')) || !AMAZON_DP_PATH.test(u.pathname);
}

// camelcamelcamel's site per Amazon store; other Amazon stores get no history link
const CAMEL_HOSTS: Record<string, string> = {
  'amazon.com': 'camelcamelcamel.com', 'amzn.com': 'camelcamelcamel.com', 'amazon.ca': 'ca.camelcamelcamel.com',
  'amazon.co.uk': 'uk.camelcamelcamel.com', 'amazon.de': 'de.camelcamelcamel.com', 'amazon.fr': 'fr.camelcamelcamel.com',
  'amazon.it': 'it.camelcamelcamel.com', 'amazon.es': 'es.camelcamelcamel.com', 'amazon.com.au': 'au.camelcamelcamel.com',
};

/**
 * camelcamelcamel history link for an ASIN on one Amazon store (its own country site), else null.
 * @param retailer `retailerOf` output, e.g. `amazon.co.uk`.
 */
export function camelUrlForAsin(retailer: string, asin: string): string | null {
  const host = CAMEL_HOSTS[retailer.toLowerCase()];
  return host && /^[A-Z0-9]{10}$/i.test(asin) ? `https://${host}/product/${asin.toUpperCase()}` : null;
}

/** camelcamelcamel history link for an Amazon product URL (a plain link; never fetched, v0.8), else null. */
export function camelUrlFor(url: string): string | null {
  const asin = amazonAsin(url);
  return asin ? camelUrlForAsin(retailerOf(url), asin) : null;
}
