import 'server-only';
import { query } from '@/lib/db';
import { visibleListing } from '@/lib/deals/visibility';
import { downloadImage, storeImage } from '@/lib/images/store';
import { AMAZON_CHECK_INTERVAL_MS, EXTRACT_TIMEOUT_MS } from './caps';
import { cleanText } from './clean';
import { amazonAsin, amazonProductUrl, cleanUrl, hasAffiliateParams, isAmazonHost, isRedirectLink, retailerOf } from './cleanUrl';
import { ingestDeps, politeImageFetch } from './deps';
import { instanceCurrency } from './currency';
import { BlockedError, GoneError, RobotCheckError } from './errors';
import { assertPublicTarget } from './track';

/** A store page we fetched and extracted ourselves (never model text). `url` is the cleaned final URL. */
export type CheckedPage = {
  url: string; title: string; priceCents: number; currency: string; inStock: boolean;
  imageUrl: string | null; retailer: string; externalId: string | null; checkedAt: string;
  /** v0.21: the store the page's offer points at (`retailerOf` its offer/seller URL), when the page names one. */
  offerRetailer?: string | null;
  /** v0.23 identity hints the page gave (valid GTIN, brand, model, MPN), for store comparison. */
  gtin?: string | null; brand?: string | null; model?: string | null; mpn?: string | null;
};

/** Why a check was refused, as a short code the agent sees. */
export class CheckRefused extends Error {
  constructor(readonly code: 'bad_url' | 'redirect_link' | 'blocked' | 'gone' | 'unsupported' | 'failed') {
    super(code);
    this.name = 'CheckRefused';
  }
}

const TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; page: CheckedPage }>();

// v0.22: Amazon store -> until when interactive checks skip it after a robot check seen here
const robotUntil = new Map<string, number>();

/** Test hook: forget cached checks and robot-check markers. */
export function __clearCheckCache(): void {
  cache.clear();
  robotUntil.clear();
}

/**
 * v0.22: true when this Amazon store showed a robot check within AMAZON_CHECK_INTERVAL_MS, seen by this process or
 * by the worker (a listing there parked `blocked` with `fail_reason = 'blocked'`). Interactive checks then skip it.
 */
async function amazonCoolingDown(retailer: string): Promise<boolean> {
  if ((robotUntil.get(retailer) ?? 0) > Date.now()) return true;
  const rows = await query(
    `select 1 from listings where retailer = $1 and status = 'blocked' and fail_reason = 'blocked'
        and last_checked_at > now() - make_interval(secs => $2::float8) limit 1`,
    [retailer, AMAZON_CHECK_INTERVAL_MS / 1000],
  );
  return rows.length > 0;
}

/**
 * Read-only product-page check for the AI agent and saved-search suggestions: `cleanUrl` (R1), the trackUrl target
 * rules (no IP literals, odd ports, private hosts, shorteners/redirectors), then our extractor over politeFetch
 * (robots.txt, host spacing, SSRF-safe hops; no bot evasion). Writes nothing; successes are cached ~10 min in-process.
 * @throws CheckRefused with a short code.
 */
export async function checkProductUrl(raw: string, signal: AbortSignal): Promise<CheckedPage> {
  let url: string;
  try {
    if (typeof raw !== 'string' || raw.length > 2048) throw new Error();
    const u = new URL(raw);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) throw new Error();
    url = cleanUrl(u.href).url;
  } catch {
    throw new CheckRefused('bad_url');
  }
  try {
    assertPublicTarget(url);
  } catch {
    throw new CheckRefused(isRedirectLink(url) ? 'redirect_link' : 'bad_url');
  }
  // v0.22: on Amazon only /dp/<ASIN> pages of a read store are fetched, at their canonical URL
  if (amazonAsin(url) || isAmazonHost(new URL(url).hostname)) {
    const canonical = amazonProductUrl(url);
    if (!canonical) throw new CheckRefused('unsupported');
    url = canonical;
    if (await amazonCoolingDown(retailerOf(url))) throw new CheckRefused('blocked');
  }
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.page;

  let ex;
  try {
    ex = await ingestDeps.extract(new URL(url), AbortSignal.any([signal, AbortSignal.timeout(EXTRACT_TIMEOUT_MS)]));
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof RobotCheckError) robotUntil.set(retailerOf(url), Date.now() + AMAZON_CHECK_INTERVAL_MS);
    throw new CheckRefused(err instanceof BlockedError ? 'blocked' : err instanceof GoneError ? 'gone' : 'failed');
  }
  // R1 (as check.ts): a page that lands on a redirector or a commission-tagged URL is never shown
  const landed = ex.finalUrl ?? url;
  if (isRedirectLink(landed) || hasAffiliateParams(landed)) throw new CheckRefused('redirect_link');
  const final = cleanUrl(landed).url;
  const page: CheckedPage = {
    url: final,
    title: cleanText(ex.title, 300) ?? retailerOf(final),
    priceCents: ex.priceCents,
    currency: await instanceCurrency(),
    inStock: ex.inStock,
    imageUrl: ex.imageUrl && /^https?:\/\//i.test(ex.imageUrl) && ex.imageUrl.length <= 2048 ? ex.imageUrl : null,
    retailer: retailerOf(final),
    externalId: cleanText(ex.externalId, 64),
    checkedAt: new Date().toISOString(),
    offerRetailer: ex.offerUrl ? retailerOf(ex.offerUrl) : null,
    gtin: ex.gtin, brand: cleanText(ex.brand, 120), model: cleanText(ex.model, 120), mpn: cleanText(ex.mpn, 120),
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(url, { at: Date.now(), page });
  if (final !== url) cache.set(final, { at: Date.now(), page });
  return page;
}

/**
 * Retailers this viewer already knows: a listing visible to them (A7) or an admin-trusted retailer.
 * Page cards from any other store get a "New store" badge.
 */
export async function knownStores(retailers: string[], viewerId: string): Promise<Set<string>> {
  if (!retailers.length) return new Set();
  const rows = await query<{ r: string }>(
    `select r from unnest($1::text[]) r
      where exists (select 1 from listings l where l.retailer = r and ${visibleListing('$2')})
         or exists (select 1 from app_settings where key = 'trusted_retailers' and jsonb_typeof(value) = 'array' and value ? r)`,
    [[...new Set(retailers)], viewerId],
  );
  return new Set(rows.map((x) => x.r));
}

/**
 * Stores a checked page's image through the S2 path (politeFetch, magic-byte sniff, 2 MB / 4096 px caps, sha256 dedupe)
 * so the browser only ever sees `/api/images/:id`. Any failure → null (the card shows a placeholder).
 */
export async function storePageImage(imageUrl: string | null, signal: AbortSignal): Promise<string | null> {
  if (!imageUrl) return null;
  try {
    return await storeImage(await downloadImage(imageUrl, politeImageFetch, signal));
  } catch {
    return null;
  }
}
