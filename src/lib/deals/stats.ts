import 'server-only';
import { query } from '@/lib/db';
import type { DealStats } from '@/lib/types';
import { API_ONLY_RETAILERS } from './retailers';
import { scoreDeal } from './score';

/** A7: SQL predicate for listing alias `l`; `v` is the viewer-id placeholder (a null viewer sees only listings >= 30 d old). */
export const visibleListing = (v: string): string =>
  `(l.created_at <= now() - interval '30 days' or l.created_by = ${v}::uuid or exists (select 1 from listing_trackers t where t.listing_id = l.id and t.user_id = ${v}::uuid))`;

type Latest = { listing_id: string; retailer: string; price_cents: number; in_stock: boolean; list_price_cents: number | null };

/**
 * Deal stats as seen by `viewerId` (A7): listings created by others count only once 30 days old, unless the viewer created or tracks them.
 * History from API_ONLY_RETAILERS is never used (licence terms); they only appear as live prices. Never reads grabs or watches.
 * `current` = cheapest in-stock latest price across visible ok listings, else cheapest out-of-stock.
 */
export async function getDealStatsFor(productId: string, viewerId: string | null): Promise<DealStats> {
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';

  const latest = await query<Latest>(
    `select distinct on (l.id) l.id as listing_id, l.retailer, pp.price_cents, pp.in_stock, pp.list_price_cents
       from listings l join price_points pp on pp.listing_id = l.id
      where l.product_id = $1 and l.status = 'ok' and ${visibleListing('$2')}
      order by l.id, pp.observed_at desc`,
    [productId, viewerId],
  );
  const best = [...latest].sort((a, b) => Number(b.in_stock) - Number(a.in_stock) || a.price_cents - b.price_cents)[0];
  const current = best ? { cents: best.price_cents, retailer: best.retailer, listingId: best.listing_id, inStock: best.in_stock } : null;

  const byRetailer = new Map<string, Latest>();
  for (const r of latest) {
    if (!r.in_stock || !best || r.retailer === best.retailer) continue;
    const prev = byRetailer.get(r.retailer);
    if (!prev || r.price_cents < prev.price_cents) byRetailer.set(r.retailer, r);
  }
  const others = [...byRetailer.values()]
    .sort((a, b) => a.price_cents - b.price_cents)
    .map((r) => ({ retailer: r.retailer, cents: r.price_cents, listingId: r.listing_id }));

  const series = await query<{ day: Date; cents: number }>(
    `select date_trunc('day', pp.observed_at) as day, min(pp.price_cents)::int as cents
       from price_points pp join listings l on l.id = pp.listing_id
      where l.product_id = $1 and l.retailer <> all($2) and ${visibleListing('$3')} and pp.in_stock and pp.observed_at >= now() - interval '365 days'
      group by 1 order by 1`,
    [productId, API_ONLY_RETAILERS, viewerId],
  );
  const [first] = await query<{ first: Date | null }>(
    `select min(pp.observed_at) as first from price_points pp join listings l on l.id = pp.listing_id where l.product_id = $1 and l.retailer <> all($2) and ${visibleListing('$3')}`,
    [productId, API_ONLY_RETAILERS, viewerId],
  );

  const score = scoreDeal({ now: new Date(), currency, current, listCents: best?.list_price_cents ?? null, others, series, firstSeen: first?.first ?? null,
    liveOnly: [...new Set([current?.retailer, ...others.map((o) => o.retailer)])].filter((r): r is string => !!r && API_ONLY_RETAILERS.includes(r)),
  });
  return { productId, currency, current, listCents: best?.list_price_cents ?? null, otherRetailers: others, ...score };
}

/** Viewer-less stats; fails closed: only listings at least 30 days old count (A7). */
export const getDealStats = (productId: string): Promise<DealStats> => getDealStatsFor(productId, null);
