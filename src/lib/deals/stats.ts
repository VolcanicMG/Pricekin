import 'server-only';
import { query } from '@/lib/db';
import type { DealStats, GetDealStats } from '@/lib/types';
import { scoreDeal, T } from './score';

import { visibleListing } from './visibility';

/** L-8: ok listings, plus failed ('error') ones while their last point is fresh; `d` is the max-age-days placeholder. Needs aliases `l`, `pp`. */
export const PRICEABLE = (d: string): string =>
  `(l.status = 'ok' or (l.status = 'error' and pp.observed_at >= now() - make_interval(days => ${d}::int)))`;

type Latest = { status: string; age_days: number; product_id: string; listing_id: string; retailer: string; price_cents: number; in_stock: boolean; list_price_cents: number | null };

/**
 * Deal stats for many products as seen by `viewerId`, in a constant 4 queries (A7: listings created by others count
 * only once 30 days old, unless the viewer created or tracks them). Never reads grabs or watches.
 * `current` = cheapest in-stock latest price across visible ok listings, else cheapest out-of-stock.
 * @param itemListingIds v0.18 A7 exception: listings linked to wishlist items the viewer can see, visible on top of the
 * predicate. Only wishlist's item reads pass it (`productsFor`); every other caller leaves it empty.
 */
export async function getDealStatsBatch(productIds: string[], viewerId: string, itemListingIds: string[] = []): Promise<Map<string, DealStats>> {
  const out = new Map<string, DealStats>();
  if (!productIds.length) return out;
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';

  const visible = `(${visibleListing('$2')} or l.id = any($3::uuid[]))`;
  const latest = await query<Latest>(
    `select distinct on (l.id) l.status, extract(epoch from now() - pp.observed_at) / 86400 as age_days, l.product_id, l.id as listing_id, l.retailer, pp.price_cents, pp.in_stock, pp.list_price_cents
       from listings l join price_points pp on pp.listing_id = l.id
      where l.product_id = any($1::uuid[]) and ${PRICEABLE('$4')} and ${visible}
      order by l.id, pp.observed_at desc`,
    [productIds, viewerId, itemListingIds, T.staleErrorDays],
  );
  const series = await query<{ product_id: string; day: Date; cents: number }>(
    `select l.product_id, date_trunc('day', pp.observed_at, 'UTC') as day, min(pp.price_cents)::int as cents
       from price_points pp join listings l on l.id = pp.listing_id
      where l.product_id = any($1::uuid[]) and ${visible} and pp.in_stock and pp.observed_at >= now() - interval '365 days'
      group by 1, 2 order by 2`,
    [productIds, viewerId, itemListingIds],
  );
  const firsts = await query<{ product_id: string; first: Date }>(
    `select l.product_id, min(pp.observed_at) as first from price_points pp join listings l on l.id = pp.listing_id
      where l.product_id = any($1::uuid[]) and ${visible} group by 1`,
    [productIds, viewerId, itemListingIds],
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
