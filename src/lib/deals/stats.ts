import 'server-only';
import { query } from '@/lib/db';
import type { GetDealStats } from '@/lib/types';
import { API_ONLY_RETAILERS } from './retailers';
import { scoreDeal } from './score';

type Latest = { listing_id: string; retailer: string; price_cents: number; in_stock: boolean; list_price_cents: number | null };

/**
 * Deal stats for one product (frozen `GetDealStats`). History from API_ONLY_RETAILERS is never used (licence terms); they only appear as live prices. Reads only products/listings/price_points/app_settings,
 * never grabs or watches (A7). `current` = cheapest in-stock latest price across ok listings, else cheapest out-of-stock.
 */
export const getDealStats: GetDealStats = async (productId) => {
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';

  const latest = await query<Latest>(
    `select distinct on (l.id) l.id as listing_id, l.retailer, pp.price_cents, pp.in_stock, pp.list_price_cents
       from listings l join price_points pp on pp.listing_id = l.id
      where l.product_id = $1 and l.status = 'ok'
      order by l.id, pp.observed_at desc`,
    [productId],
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
      where l.product_id = $1 and l.retailer <> all($2) and pp.in_stock and pp.observed_at >= now() - interval '365 days'
      group by 1 order by 1`,
    [productId, API_ONLY_RETAILERS],
  );
  const [first] = await query<{ first: Date | null }>(
    `select min(pp.observed_at) as first from price_points pp join listings l on l.id = pp.listing_id where l.product_id = $1 and l.retailer <> all($2)`,
    [productId, API_ONLY_RETAILERS],
  );

  const score = scoreDeal({ now: new Date(), currency, current, listCents: best?.list_price_cents ?? null, others, series, firstSeen: first?.first ?? null,
    liveOnly: [...new Set([current?.retailer, ...others.map((o) => o.retailer)])].filter((r): r is string => !!r && API_ONLY_RETAILERS.includes(r)),
  });
  return { productId, currency, current, listCents: best?.list_price_cents ?? null, otherRetailers: others, ...score };
};
