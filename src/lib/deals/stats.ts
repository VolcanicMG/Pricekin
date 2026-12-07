import 'server-only';
import { query } from '@/lib/db';
import type { DealStats, GetDealStats } from '@/lib/types';
import { scoreDeal, T } from './score';

import { visibleListing } from './visibility';

/**
 * L-8: ok listings, plus failed ('error') ones while their last point is fresh (`d`, the max-age-days placeholder).
 * Needs aliases `l`, `pp`.
 */
export const PRICEABLE = (d: string): string =>
  `(l.status = 'ok' or (l.status = 'error' and pp.observed_at >= now() - make_interval(days => ${d}::int)))`;

type Latest = { status: string; age_days: number; product_id: string; listing_id: string; retailer: string; price_cents: number; in_stock: boolean; list_price_cents: number | null };

/**
 * Deal stats for many products as seen by `viewerId`, in a constant 4 queries (A7: listings created by others count
 * only once 30 days old, unless the viewer created or tracks them). v0.30: plus the stores the viewer linked to a
 * product ("Add another store"), for that viewer only. Never reads grabs or watches.
 * `current` = cheapest in-stock latest price across visible ok listings, else cheapest out-of-stock.
 */
export async function getDealStatsBatch(productIds: string[], viewerId: string): Promise<Map<string, DealStats>> {
  return statsBatch(productIds, {
    source: `select l.product_id, l.id as listing_id from listings l where l.product_id = any($1::uuid[]) and ${visibleListing('$2')}
             union
             select s.product_id, s.listing_id from user_store_links s join listings l on l.id = s.listing_id
              where s.user_id = $2::uuid and s.product_id = any($1::uuid[]) and ${visibleListing('$2')}`,
    params: [viewerId],
  });
}

/**
 * v0.18 A7 exception: stats of exactly these listings, each on its own (no visibility predicate), keyed by listing id;
 * `productId` in each result is the listing id. Only wishlist's item reads call it, with the listing linked to an item
 * the viewer can see (`productsFor`).
 */
export async function getListingStatsBatch(listingIds: string[]): Promise<Map<string, DealStats>> {
  return statsBatch(listingIds, { source: 'select l.id as product_id, l.id as listing_id from listings l where l.id = any($1::uuid[])', params: [] });
}

/**
 * Shared body: `source` is SQL yielding `(product_id, listing_id)` pairs (the key each listing counts under; a listing
 * may count for several keys), with `$1` = the keys and `params` from `$2`.
 */
async function statsBatch(productIds: string[], scope: { source: string; params: unknown[] }): Promise<Map<string, DealStats>> {
  const out = new Map<string, DealStats>();
  if (!productIds.length) return out;
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';

  const params = [productIds, ...scope.params];
  const from = `(${scope.source}) k join listings l on l.id = k.listing_id join price_points pp on pp.listing_id = l.id`;
  const latest = await query<Latest>(
    `select distinct on (k.product_id, l.id) l.status, extract(epoch from now() - pp.observed_at) / 86400 as age_days, k.product_id, l.id as listing_id, l.retailer, pp.price_cents, pp.in_stock, pp.list_price_cents
       from ${from}
      where ${PRICEABLE(`$${params.length + 1}`)}
      order by k.product_id, l.id, pp.observed_at desc`,
    [...params, T.staleErrorDays],
  );
  const series = await query<{ product_id: string; day: Date; cents: number }>(
    `select k.product_id, date_trunc('day', pp.observed_at, 'UTC') as day, min(pp.price_cents)::int as cents
       from ${from}
      where pp.in_stock and pp.observed_at >= now() - interval '365 days'
      group by 1, 2 order by 2`,
    params,
  );
  const firsts = await query<{ product_id: string; first: Date }>(
    `select k.product_id, min(pp.observed_at) as first from ${from} group by 1`,
    params,
  );

  for (const productId of productIds) {
    const mine = latest.filter((r) => r.product_id === productId);
    const best = [...mine].sort((a, b) => Number(b.in_stock) - Number(a.in_stock) || a.price_cents - b.price_cents)[0];
    const current = best ? { cents: best.price_cents, retailer: best.retailer, listingId: best.listing_id, inStock: best.in_stock } : null;
    const byRetailer = new Map<string, Latest>();
    for (const r of mine) {
      if (!r.in_stock || !best || r.retailer === best.retailer) continue;
      const prev = byRetailer.get(r.retailer);
      if (!prev || r.price_cents < prev.price_cents) byRetailer.set(r.retailer, r);
    }
    const others = [...byRetailer.values()]
      .sort((a, b) => a.price_cents - b.price_cents)
      .map((r) => ({ retailer: r.retailer, cents: r.price_cents, listingId: r.listing_id }));
    const score = scoreDeal({
      now: new Date(), currency, current, staleDays: best?.status === 'error' ? Math.floor(best.age_days) : null, listCents: best?.list_price_cents ?? null, others,
      series: series.filter((r) => r.product_id === productId),
      firstSeen: firsts.find((r) => r.product_id === productId)?.first ?? null,
    });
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
