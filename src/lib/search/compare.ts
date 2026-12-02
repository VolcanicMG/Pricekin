import 'server-only';
import { query } from '@/lib/db';
import { getDealStats, getListingStatsBatch, resolveProductId } from '@/lib/deals/stats';
import { visibleListing } from '@/lib/deals/visibility';
import { HttpError } from '@/lib/http/errors';
import { normalizeGtin } from '@/lib/ingest/adapters/util';
import { CheckRefused, type CheckedPage } from '@/lib/ingest/checkUrl';
import { amazonAsin, amazonProductUrl } from '@/lib/ingest/cleanUrl';
import type { SearchHit } from '@/lib/ingest/searchMatch';
import { trackUrl } from '@/lib/ingest/track';
import type { Verdict } from '@/lib/types';
import { matchTier, type Identity, type MatchTier } from './identity';
import { searchConfig } from '@/lib/ingest/searchPrice';
import { blockedStores, pool, searxngHits, takeUserDay, TROUBLE, userDayLeft, WEB_LIMITS, webDeps, webQuery, webSearchOn } from './web';
import { filterProductHits, type WebCandidate } from './webFilter';

/** Most SearXNG queries per compare. */
export const COMPARE_MAX_QUERIES = 2;
const TITLE_WORDS = 8;

/** One verified store page next to this product. `url` is the page we checked (R1). */
export type CompareRow = {
  url: string; title: string; retailer: string; priceCents: number; currency: string; inStock: boolean;
  tier: MatchTier; verdict: Verdict | null; diffCents: number | null; cheapest: boolean; checkedAt: string;
};
/**
 * `POST /api/products/:id/compare`. `matches` = exact/likely (the comparison), `others` = possible (shown apart, never
 * compared or attachable). `bestCents` = the product's current best price for this viewer (A7). `searched` = the queries sent.
 */
export type CompareResult = { matches: CompareRow[]; others: CompareRow[]; bestCents: number | null; searched: string[]; trouble: string | null };

type ProductIdentity = Identity & { id: string; listed: Set<string> };

/**
 * The product as this viewer may see it (v0.9 A7: through ≥1 visible listing), its identity hints and the retailers of
 * its visible listings. GTIN: the trusted `products.gtin`, else a `page_gtin` from a listing the viewer created or
 * tracks (never one another user's page claimed).
 * @throws HttpError 404 when the product is unknown or invisible to the viewer.
 */
export async function visibleProduct(requested: string, viewerId: string): Promise<ProductIdentity> {
  const id = await resolveProductId(requested);
  const [p] = await query<{ id: string; title: string; brand: string | null; gtin: string | null; mpn: string | null; model: string | null }>(
    `select p.id, p.title, p.brand, p.mpn, p.model,
            coalesce(p.gtin, (select l.page_gtin from listings l where l.product_id = p.id and l.page_gtin is not null
                                 and (l.created_by = $2 or exists (select 1 from listing_trackers t where t.listing_id = l.id and t.user_id = $2))
                               order by l.created_at, l.id limit 1)) gtin
       from products p
      where p.id = $1 and exists (select 1 from listings l where l.product_id = p.id and ${visibleListing('$2')})`,
    [id, viewerId],
  );
  if (!p) throw new HttpError('not_found');
  const ls = await query<{ retailer: string }>(`select distinct l.retailer from listings l where l.product_id = $1 and ${visibleListing('$2')}`, [id, viewerId]);
  return { ...p, listed: new Set(ls.map((l) => l.retailer)) };
}

/**
 * The searches for a product, at most two: its GTIN in quotes when known, then brand + model/MPN + the title's first
 * words (repeated words dropped, `webQuery`-capped). Only the product's own title and identifiers, never user data.
 */
export function compareQueries(p: Identity): string[] {
  const out: string[] = [];
  const gtin = normalizeGtin(p.gtin);
  if (gtin) out.push(`"${gtin}"`);
  const seen = new Set<string>();
  const parts: string[] = [];
  const titleWords = p.title.replace(/["“”]/g, ' ').split(/\s+/).slice(0, TITLE_WORDS);
  for (const w of [...(p.brand?.split(/\s+/) ?? []), ...(p.mpn ?? p.model ?? '').split(/\s+/), ...titleWords]) {
    const k = w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (!k || seen.has(k)) continue;
    seen.add(k);
    parts.push(w.replace(/[,;:]+$/, ''));
  }
  const text = webQuery(parts.join(' ').replace(/["“”]/g, ''));
  if (text.length >= 2) out.push(text);
  return out.slice(0, COMPARE_MAX_QUERIES);
}

/** Of these listings' URLs, the stats of those already tracked here and visible to the viewer (A7), keyed by URL. */
async function knownVerdicts(urls: string[], viewerId: string): Promise<Map<string, Verdict>> {
  if (!urls.length) return new Map();
  const rows = await query<{ id: string; url: string }>(`select l.id, l.url from listings l where l.url = any($1::text[]) and ${visibleListing('$2')}`, [urls, viewerId]);
  const stats = await getListingStatsBatch(rows.map((r) => r.id));
  const out = new Map<string, Verdict>();
  for (const r of rows) {
    const v = stats.get(r.id)?.verdict;
    if (v && v !== 'unknown') out.set(r.url, v);
  }
  return out;
}

/**
 * v0.23 "Compare stores": finds the same product at other stores. ≤2 SearXNG queries (`compareQueries`), each through
 * the web-search budget and the user's daily share (checked up front: with fewer left than queries, only those run and
 * `trouble` says so; a trouble note may accompany partial results) →
 * `filterProductHits` → drop stores this product already lists (viewer-visible), Amazon stores we don't read and stores
 * known to wall checks → ≤6 `checkProductUrl` calls, 3 at a time, in the web-search wall clock → `matchTier` against
 * the product. Writes nothing.
 * @throws HttpError 404 when web search is off/not configured or the product isn't visible; 429 over the daily share.
 */
export async function compareStores(requested: string, viewerId: string, signal: AbortSignal = new AbortController().signal): Promise<CompareResult> {
  if (!(await webSearchOn())) throw new HttpError('not_found');
  const p = await visibleProduct(requested, viewerId);
  let queries = compareQueries(p);
  const searched: string[] = [];
  const hits: SearchHit[] = [];
  let trouble: string | null = null;
  // the user's daily share must cover every query up front; short of that, run what it covers and say so
  const left = userDayLeft(viewerId, (await searchConfig()).searxngDailyBudget);
  if (left === 0) takeUserDay(viewerId, (await searchConfig()).searxngDailyBudget);
  if (left < queries.length) {
    queries = queries.slice(0, left);
    trouble = TROUBLE.share;
  }
  const amazonUnread = (c: WebCandidate) => amazonAsin(c.url) !== null && amazonProductUrl(c.url) === null;
  const fresh = (cands: WebCandidate[]) => cands.filter((c) => !p.listed.has(c.retailer) && !amazonUnread(c));
  // GTIN searches turn up barcode sites and marketplaces more than stores (live check, 12-01), so the text query always runs too
  for (const q of queries) {
    searched.push(q);
    let r;
    try {
      r = await searxngHits(q, viewerId, signal);
    } catch (err) {
      // the share ran out mid-compare (another tab): keep what the first query found
      if (!(err instanceof HttpError) || err.status !== 429 || !hits.length) throw err;
      r = { trouble: TROUBLE.share };
    }
    if ('trouble' in r) {
      trouble = r.trouble;
      break;
    }
    hits.push(...r.hits);
  }
  const cands = fresh(filterProductHits(hits));
  const blocked = await blockedStores(cands.map((c) => c.retailer), viewerId);
  const toCheck = cands.filter((c) => !blocked.has(c.retailer)).slice(0, WEB_LIMITS.checks);
  const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(WEB_LIMITS.checkWallMs)]);
  const pages: CheckedPage[] = [];
  await pool(toCheck, WEB_LIMITS.checkConcurrency, async (c) => {
    try {
      pages.push(await webDeps.check(c.url, checkSignal));
    } catch (err) {
      if (signal.aborted) throw err;
    }
  });

  const deal = await getDealStats(p.id, viewerId);
  const bestCents = deal.current?.cents ?? null;
  const seen = new Set<string>();
  const rows: CompareRow[] = [];
  for (const page of pages) {
    // an editorial page selling elsewhere, a redirect onto a store we already list, or a duplicate
    if ((page.offerRetailer && page.offerRetailer !== page.retailer) || p.listed.has(page.retailer) || seen.has(page.url)) continue;
    seen.add(page.url);
    rows.push({
      url: page.url, title: page.title, retailer: page.retailer, priceCents: page.priceCents, currency: page.currency, inStock: page.inStock,
      tier: matchTier(p, pageIdentity(page)), verdict: null, diffCents: bestCents === null ? null : page.priceCents - bestCents, cheapest: false, checkedAt: page.checkedAt,
    });
  }
  const verdicts = await knownVerdicts(rows.map((r) => r.url), viewerId);
  for (const r of rows) r.verdict = verdicts.get(r.url) ?? null;
  const order = (a: CompareRow, b: CompareRow) => Number(b.inStock) - Number(a.inStock) || a.priceCents - b.priceCents;
  const matches = rows.filter((r) => r.tier !== 'possible').sort(order);
  if (matches[0]?.inStock) matches[0].cheapest = true;
  const others = rows.filter((r) => r.tier === 'possible').sort(order);
  return { matches, others, bestCents, searched, trouble };
}

const pageIdentity = (page: CheckedPage): Identity => ({ title: page.title, brand: page.brand ?? null, gtin: page.gtin ?? null, mpn: page.mpn ?? null, model: page.model ?? null });

/**
 * v0.23 "Add this store": attaches a store page to THIS product as a new tracked listing (never merges products).
 * 404 when web search is off or the viewer can't see the product (A7); takes one unit of the user's web-search share;
 * the page is checked again here (`checkProductUrl`, ≤10 min cache) and must still match `exact` or `likely`, sell on
 * its own store and be at a store the viewer doesn't already see on this product; then `trackUrl` with the product as
 * its target (tracking caps; a URL tracked as another product → 409). The new listing is `origin = 'attach'`: private
 * to its trackers (`publishedListing`), priced at once, never filling the product's identifiers; audited
 * `user.listing_attach` with `via: 'compare'`.
 * @throws HttpError 404 (off, product), 429 (share), 409 conflict (no match, unreadable, store already listed, other product), track_limit, busy.
 */
export async function attachListing(url: string, requested: string, viewerId: string, ipPrefix: string | null, signal: AbortSignal) {
  if (!(await webSearchOn())) throw new HttpError('not_found');
  const p = await visibleProduct(requested, viewerId);
  // one unit of the user's web-search share per attach (each re-checks a page)
  takeUserDay(viewerId, (await searchConfig()).searxngDailyBudget);
  let page: CheckedPage;
  try {
    page = await webDeps.check(url, signal);
  } catch (err) {
    if (signal.aborted || !(err instanceof CheckRefused)) throw err;
    throw new HttpError('conflict', 409, "We couldn't read this store page right now, so it can't be added.");
  }
  const tier = matchTier(p, pageIdentity(page));
  if (tier === 'possible' || (page.offerRetailer && page.offerRetailer !== page.retailer)) {
    throw new HttpError('conflict', 409, "This page doesn't clearly match the product, so it can't be added here.");
  }
  // one store per product from compare; only the viewer's visible listings count (A7, as compare excludes them)
  if (p.listed.has(page.retailer)) throw new HttpError('conflict', 409, 'This product is already tracked at that store.');
  return trackUrl(page.url, viewerId, { productId: p.id, page, audit: { ipPrefix, meta: { via: 'compare', tier, retailer: page.retailer } } });
}
