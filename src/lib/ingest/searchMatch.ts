// v0.20 search price fallback: provider-neutral search results and their deterministic matching (no I/O, no AI).
import type { FailReason, ListingStatus } from '@/lib/types';
import { amazonAsin, cleanUrl, isRedirectLink, retailerOf } from './cleanUrl';

/** `error` reasons that mean "the page won't give us a price" (bot wall, robots, no product, connection trouble). */
export const SEARCH_FAIL_REASONS: readonly FailReason[] = ['blocked', 'robots', 'no_product', 'network'];

/** Whether a listing's page status makes it eligible for the search fallback (the worker's claim query mirrors this). */
export function searchEligible(status: ListingStatus, failReason: FailReason | null | undefined): boolean {
  return status === 'blocked' || status === 'unsupported' || (status === 'error' && !!failReason && SEARCH_FAIL_REASONS.includes(failReason));
}

/**
 * One search result, normalized by a `SearchSource` (any provider). Every string is bounded by the source. Search data
 * is untrusted: never rendered as HTML, never linked. `price` is set only when a source returns a structured price.
 */
export type SearchHit = { url: string; title: string; snippets: string[]; price?: { cents: number; currency: string } };

/**
 * A web search provider for the price fallback. Implementations own their fixed endpoint and credentials (never
 * admin-configurable, S1/SSRF) and return ≤20 normalized hits; matching, extraction, storage and caps never see the provider.
 */
export interface SearchSource {
  /** Short provider name for logs (never a credential). */
  readonly name: string;
  search(query: string, signal: AbortSignal): Promise<SearchHit[]>;
}

/** Bounds every source applies when normalizing (≤20 hits, URL ≤2048, text ≤1000, ≤6 snippets). */
export const HIT_LIMITS = { results: 20, url: 2048, text: 1000, snippets: 6 } as const;
/** Longest product title put in a query. */
export const MAX_QUERY_TITLE = 120;

/**
 * The search query: `site:<retailer> "<title>"`. The title is cleaned of quotes/operators and capped; when it is
 * missing or just the store id (e.g. an Amazon placeholder titled with its ASIN), the store id is searched instead.
 * @returns null when there is nothing worth searching for.
 */
export function buildQuery(retailer: string, title: string, storeId: string | null): string | null {
  const t = title.normalize('NFC').replace(/[\p{Cc}\p{Cf}"“”]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_TITLE).trim();
  const useId = storeId && (t.length < 4 || t.toUpperCase() === storeId.toUpperCase());
  if (useId) return `site:${retailer} ${storeId}`;
  return t.length >= 4 ? `site:${retailer} "${t}"` : null;
}

/** The store's own product id for the known stores (else null): Walmart, Target, Best Buy, Amazon. */
type Key = { store: 'walmart' | 'target' | 'bestbuy' | 'amazon'; id: string | null } | { store: 'path'; id: string };

function keyOf(u: URL, retailer: string): Key {
  const path = u.pathname;
  if (retailer === 'walmart.com') return { store: 'walmart', id: /^\/ip\/(?:[^/]+\/)?(\d{4,})(?:\/|$)/.exec(path)?.[1] ?? null };
  if (retailer === 'target.com') {
    // ?preselect= picks a variant (its own TCIN) on a parent product page
    const pre = u.searchParams.get('preselect');
    const tcin = /\/A-(\d{4,})(?:[/?#]|$)/.exec(path)?.[1] ?? null;
    // a path id and a query id that disagree name two products: no match
    if (pre && tcin && pre !== tcin) return { store: 'target', id: null };
    return { store: 'target', id: pre && /^\d{4,}$/.test(pre) ? pre : tcin };
  }
  if (retailer === 'bestbuy.com') {
    const sku = u.searchParams.get('skuId');
    const dotP = /\/(\d{4,})\.p$/.exec(path)?.[1];
    if (sku && dotP && sku !== dotP) return { store: 'bestbuy', id: null };
    const id = (sku && /^\d{4,}$/.test(sku) ? sku : null)
      ?? /\/sku\/(\d{4,})(?:\/|$)/.exec(path)?.[1]
      ?? /\/(\d{4,})\.p$/.exec(path)?.[1]
      ?? /^\/product\/[^/]+\/([A-Z0-9]{8,12})(?:\/|$)/i.exec(path)?.[1]?.toUpperCase()
      ?? null;
    return { store: 'bestbuy', id };
  }
  const asin = amazonAsin(u.href);
  if (asin || /^(amazon\.[a-z.]{2,6}|amzn\.com)$/.test(retailer)) return { store: 'amazon', id: asin };
  return { store: 'path', id: path.replace(/\/+$/, '') };
}

/**
 * True only when a search result URL is the listing's own product page: after `cleanUrl`, the same store host
 * (`retailerOf`, so `walmart.com.evil.example` or `evilwalmart.com` never match) and the same product id
 * (Walmart `/ip/<id>`, Target `A-<tcin>` or `?preselect=`, Best Buy `skuId`/`/sku/<id>`/`<id>.p`/product code,
 * Amazon ASIN); other stores need the exact same path. Redirector/shortener URLs never match.
 * @param listingUrl The listing's stored (already cleaned) URL.
 * @param resultUrl An untrusted URL from a search result.
 */
export function sameProduct(listingUrl: string, resultUrl: string): boolean {
  let mine: URL;
  let theirs: URL;
  try {
    mine = new URL(listingUrl);
    const raw = new URL(resultUrl);
    if (raw.protocol !== 'https:' && raw.protocol !== 'http:') return false;
    // a shortener/redirector is refused before cleanUrl could unwrap it
    if (isRedirectLink(raw.href)) return false;
    const clean = cleanUrl(resultUrl).url;
    if (isRedirectLink(clean)) return false;
    theirs = new URL(clean);
    // the raw host must already be the store: no unwrapping a redirector into a match
    if (retailerOf(raw.href) !== retailerOf(clean)) return false;
  } catch {
    return false;
  }
  const retailer = retailerOf(mine.href);
  if (retailerOf(theirs.href) !== retailer || theirs.port !== mine.port) return false;
  const a = keyOf(mine, retailer);
  const b = keyOf(theirs, retailer);
  if (a.store !== b.store || !a.id || !b.id) return false;
  if (a.store === 'path' && (a.id === '' || a.id === '/')) return false;
  return a.id === b.id;
}

const SYMBOLS: Record<string, string[]> = {
  USD: ['US$', '$'], CAD: ['CA$', 'C$', '$'], AUD: ['AU$', 'A$', '$'], NZD: ['NZ$', '$'], GBP: ['£'], EUR: ['€'],
};
const esc = (s: string) => s.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&');
// "$19.9" or "$19.995" is malformed, not $19 / $19.99
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{2}))?(?!\d)(?![.,]\d)`;
// context that makes an amount not the current price
const BEFORE_NOT_PRICE = /(?:\bwas|\breg\.?|\bregular(?:ly)?|\blist(?:\s+price)?|\bmsrp|\borig(?:inal(?:ly)?)?|\bcompare(?:d)?(?:\s+(?:at|to))?|\bsave|\bsavings|\bover|\borders?|\bspend|\bshipping|\bdelivery|\bcredit|\breward|\bgift\s*card|\bfrom|\bstarting\s+at|\bas\s+low\s+as|\bup\s+to|\bfor|\d+\s*\/)\s*:?\s*$/i;
// discounts, instalments, unit prices ("$0.12/count", "/oz"), and a range whose second number has no symbol ("$10 - 20")
const AFTER_NOT_PRICE = /^\s*(?:off\b|\/\s*mo|per\s+month|a\s+month|\/\s*month|monthly|or\s+more|\+|\/\s*(?:count|ct|ea|each|oz|fl\.?\s*oz|lb|kg|g|ml|l|unit|pack|pk|ft|sq\.?\s*ft)\b|per\s+(?:count|ounce|oz|pound|lb|each|unit)\b|(?:[-–—]|to)\s*\d)/i;
const BEFORE_CURRENT = /(?:\bnow|\bsale(?:\s+price)?|\bcurrent(?:\s+price)?|\bour\s+price|\bprice)\s*:?\s*$/i;
const OUT_OF_STOCK = /\b(?:out of stock|sold out|currently unavailable|no longer available)\b/i;

/** Snippet text as plain text: tags dropped, a few entities decoded, whitespace collapsed. */
function plain(s: string): string {
  return s.replace(/<[^>]{0,200}>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&#36;|&dollar;/g, '$').replace(/&pound;/g, '£').replace(/&euro;/g, '€').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

/**
 * The current price in one matched result's own structured price (if the source gave one in our currency), else its
 * title and snippets (never another result's).
 * Rules: amounts after was/reg/list/save/from/shipping-style words, before "off"/"/mo", or in a range are not the
 * price; if exactly one distinct amount is marked current ("now", "sale", "price:") it wins; else exactly one
 * distinct remaining amount; anything else (several candidates) is skipped. Only the instance currency's symbols count.
 * @param hit A result that already passed `sameProduct`.
 * @param currency Instance currency (ISO 4217).
 * @returns Integer cents (1..1e9) and stock, or null.
 */
export function extractPrice(hit: SearchHit, currency: string): { cents: number; inStock: boolean } | null {
  const cur = currency.toUpperCase();
  const syms = [...(SYMBOLS[cur] ?? []), cur].map(esc).join('|');
  const re = new RegExp(String.raw`(?:${syms})\s?${AMOUNT}`, 'g');
  // a price range ("$19.99 - $49.99", "$10 to $20") has no single price
  const rangeBefore = new RegExp(String.raw`(?:${syms})\s?[\d,.]+\s*(?:[-–—]|to)\s*$`, 'i');
  const rangeAfter = new RegExp(String.raw`^\s*(?:[-–—]|to)\s*(?:${syms})\s?\d`, 'i');
  const texts = [hit.title, ...hit.snippets].map(plain);
  const inStock = !texts.some((t) => OUT_OF_STOCK.test(t));
  // a source's structured price for this exact result wins when it is in our currency
  if (hit.price && hit.price.currency.toUpperCase() === cur && Number.isSafeInteger(hit.price.cents) && hit.price.cents >= 1 && hit.price.cents <= 1e9) {
    return { cents: hit.price.cents, inStock };
  }
  const current = new Set<number>();
  const plainOnes = new Set<number>();
  for (const t of texts) {
    for (const m of t.matchAll(re)) {
      const start = m.index!;
      const before = t.slice(Math.max(0, start - 28), start);
      // a symbol glued to a word ("US$" inside "AUS$") is not ours
      if (/[A-Za-z]$/.test(before) && !/\s$/.test(before)) continue;
      const after = t.slice(start + m[0].length, start + m[0].length + 16);
      const cents = Number(m[1]!.replace(/,/g, '')) * 100 + Number(m[2] ?? 0);
      if (!Number.isSafeInteger(cents) || cents < 1 || cents > 1e9) continue;
      if (BEFORE_NOT_PRICE.test(before) || AFTER_NOT_PRICE.test(after) || rangeBefore.test(before) || rangeAfter.test(after)) continue;
      (BEFORE_CURRENT.test(before) ? current : plainOnes).add(cents);
    }
  }
  const pick = current.size ? (current.size === 1 ? [...current][0]! : null) : plainOnes.size === 1 ? [...plainOnes][0]! : null;
  if (pick === null) return null;
  return { cents: pick, inStock };
}

/**
 * The first result that is the listing's own page and carries a clear price. Results for other URLs are never read
 * for prices, even when they look like the same product.
 */
export function priceFromHits(listingUrl: string, hits: SearchHit[], currency: string): { cents: number; inStock: boolean } | null {
  for (const h of hits) {
    if (!sameProduct(listingUrl, h.url)) continue;
    const p = extractPrice(h, currency);
    if (p) return p;
  }
  return null;
}
