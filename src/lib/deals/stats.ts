import 'server-only';
import { query } from '@/lib/db';
import type { DealStats, GetDealStats } from '@/lib/types';
import { SEARCH_POINT_FRESH_DAYS } from '@/lib/ingest/caps';
import { scoreDeal, T } from './score';

import { visibleListing } from './visibility';

/**
 * L-8: ok listings, plus failed ('error') ones while their last point is fresh (`d`, the max-age-days placeholder); v0.20:
 * plus search-fallback points (`source = 'search'`) younger than SEARCH_POINT_FRESH_DAYS (longest cold interval + 1 day),
 * whatever the page status except `gone`. Needs aliases `l`, `pp`.
 */
export const PRICEABLE = (d: string): string =>
  `(l.status = 'ok' or (l.status = 'error' and pp.observed_at >= now() - make_interval(days => ${d}::int))
    or (pp.source = 'search' and l.status <> 'gone' and pp.observed_at >= now() - interval '${SEARCH_POINT_FRESH_DAYS} days'))`;

type Latest = { status: string; source: string; age_days: number; product_id: string; listing_id: string; retailer: string; price_cents: number; in_stock: boolean; list_price_cents: number | null };

/**
 * Deal stats for many products as seen by `viewerId`, in a constant 4 queries (A7: listings created by others count
 * only once 30 days old, unless the viewer created or tracks them). Never reads grabs or watches.
 * `current` = cheapest in-stock latest price across visible ok listings, else cheapest out-of-stock.
 */
export async function getDealStatsBatch(productIds: string[], viewerId: string): Promise<Map<string, DealStats>> {
  return statsBatch(productIds, { key: 'l.product_id', where: visibleListing('$2'), params: [viewerId] });
}

/**
 * v0.18 A7 exception: stats of exactly these listings, each on its own (no visibility predicate), keyed by listing id;
 * `productId` in each result is the listing id. Only wishlist's item reads call it, with the listing linked to an item
 * the viewer can see (`productsFor`).
 */
export async function getListingStatsBatch(listingIds: string[]): Promise<Map<string, DealStats>> {
  return statsBatch(listingIds, { key: 'l.id', where: 'true', params: [] });
}

/** Shared body: `key` groups listings (per product, or per listing); `where` + `params` ($2…) scope them. */
async function statsBatch(productIds: string[], scope: { key: 'l.product_id' | 'l.id'; where: string; params: unknown[] }): Promise<Map<string, DealStats>> {
  const out = new Map<string, DealStats>();
  if (!productIds.length) return out;
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';

  const params = [productIds, ...scope.params];
  const visible = `${scope.key} = any($1::uuid[]) and ${scope.where}`;
  const latest = await query<Latest>(
    `select distinct on (l.id) l.status, pp.source, extract(epoch from now() - pp.observed_at) / 86400 as age_days, ${scope.key} as product_id, l.id as listing_id, l.retailer, pp.price_cents, pp.in_stock, pp.list_price_cents
       from listings l join price_points pp on pp.listing_id = l.id
      where ${visible} and ${PRICEABLE(`$${params.length + 1}`)}
      order by l.id, pp.observed_at desc`,
    [...params, T.staleErrorDays],
  );
  const series = await query<{ product_id: string; day: Date; cents: number }>(
    `select ${scope.key} as product_id, date_trunc('day', pp.observed_at, 'UTC') as day, min(pp.price_cents)::int as cents
       from price_points pp join listings l on l.id = pp.listing_id
      where ${visible} and pp.in_stock and pp.observed_at >= now() - interval '365 days'
      group by 1, 2 order by 2`,
    params,
  );
  const firsts = await query<{ product_id: string; first: Date }>(
    `select ${scope.key} as product_id, min(pp.observed_at) as first from price_points pp join listings l on l.id = pp.listing_id
      where ${visible} group by 1`,
    params,
  );

  for (const productId of productIds) {
    const mine = latest.filter((r) => r.product_id === productId);
    const best = [...mine].sort((a, b) => Number(b.in_stock) - Number(a.in_stock) || a.price_cents - b.price_cents)[0];
    const viaSearch = (r: Latest) => (r.source === 'search' ? { viaSearch: true } : {});
    const current = best ? { cents: best.price_cents, retailer: best.retailer, listingId: best.listing_id, inStock: best.in_stock, ...viaSearch(best) } : null;
    const byRetailer = new Map<string, Latest>();
    for (const r of mine) {
      if (!r.in_stock || !best || r.retailer === best.retailer) continue;
      const prev = byRetailer.get(r.retailer);
      if (!prev || r.price_cents < prev.price_cents) byRetailer.set(r.retailer, r);
    }
    const others = [...byRetailer.values()]
      .sort((a, b) => a.price_cents - b.price_cents)
      .map((r) => ({ retailer: r.retailer, cents: r.price_cents, listingId: r.listing_id, ...viaSearch(r) }));
    const score = scoreDeal({
      now: new Date(), currency, current, staleDays: best?.status === 'error' && best.source !== 'search' ? Math.floor(best.age_days) : null, listCents: best?.list_price_cents ?? null, others,
      series: series.filter((r) => r.product_id === productId),
      firstSeen: firsts.find((r) => r.product_id === productId)?.first ?? null,
    });
    // v0.20: the verdict may use search prices, but always says so
    if (current?.viaSearch) score.reasons.push(`The ${current.retailer} price comes from search results, not a page check, so it may lag the store.`);
    out.set(productId, { productId, currency, current, listCents: best?.list_price_cents ?? null, otherRetailers: others, ...score });
  }
  return out;
}

/** One-hop merge resolution (`products.merged_into`): the id to read, or the input id when not merged/unknown. */
export async function resolveProductId(id: string): Promise<string> {
  const [r] = await query<{ merged_into: string | null }>('select merged_into from products where id = $1', [id]);
  return r?.merged_into ?? id;
}

/** Deal stats for one product as seen by `viewerId` (frozen `GetDealStats`; A7 visibility via {@link getDealStatsBatch}). A merged product returns its target's stats and id. */
export const getDealStats: GetDealStats = async (productId, viewerId) => {
  const id = await resolveProductId(productId);
  return (await getDealStatsBatch([id], viewerId)).get(id)!;
};
