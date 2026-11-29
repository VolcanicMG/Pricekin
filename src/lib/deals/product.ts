import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { PriceHistory, ProductPage } from '@/lib/types';
import { getDealStats, resolveProductId, visibleListing } from './stats';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates a path id; anything that is not a uuid is a 404 (never leaks existence rules). */
export function productIdOr404(id: string | undefined): string {
  if (!id || !UUID.test(id)) throw new HttpError('not_found');
  return id;
}

/** Product (a merged one resolves to its target, so `id` may differ from the request), its visible listings (A7) (latest point each) and deal stats. Throws 404 for an unknown product. */
export async function getProductPage(requested: string, viewerId: string): Promise<ProductPage> {
  const id = await resolveProductId(requested);
  const [p] = await query<{ id: string; title: string; brand: string | null; category: string | null; gtin: string | null; model: string | null; unit_qty: string | null; unit_kind: string | null; image_id: string | null }>(
    'select id, title, brand, category, gtin, model, unit_qty, unit_kind, image_id from products where id = $1',
    [id],
  );
  if (!p) throw new HttpError('not_found');
  const ls = await query<{ id: string; retailer: string; url: string; status: 'ok' | 'blocked' | 'gone' | 'error'; had_affiliate_tag: boolean; price_cents: number | null; in_stock: boolean | null; last_checked_at: Date | null }>(
    `select l.id, l.retailer, l.url, l.status, l.had_affiliate_tag, pp.price_cents, pp.in_stock, l.last_checked_at
       from listings l left join lateral (
         select price_cents, in_stock from price_points where listing_id = l.id order by observed_at desc limit 1) pp on true
      where l.product_id = $1 and ${visibleListing('$2')} order by l.retailer, l.created_at, l.id`,
    [id, viewerId],
  );
  return {
    id: p.id, title: p.title, brand: p.brand, category: p.category, gtin: p.gtin, model: p.model,
    unitQty: p.unit_qty == null ? null : Number(p.unit_qty), unitKind: p.unit_kind, imageId: p.image_id,
    listings: ls.map((l) => ({
      id: l.id, retailer: l.retailer, url: l.url, status: l.status, hadAffiliateTag: l.had_affiliate_tag,
      currentCents: l.price_cents, inStock: l.in_stock, lastCheckedAt: l.last_checked_at?.toISOString() ?? null,
    })),
    deal: await getDealStats(id, viewerId),
  };
}

/** Raw price points of visible listings (A7) for a product over the last `days` days (capped at 20k rows). Throws 404 for an unknown product. */
export async function getPriceHistory(requested: string, days: number, viewerId: string): Promise<PriceHistory> {
  const id = await resolveProductId(requested);
  const [p] = await query('select 1 from products where id = $1', [id]);
  if (!p) throw new HttpError('not_found');
  const rows = await query<{ listing_id: string; at: Date; cents: number }>(
    `select pp.listing_id, pp.observed_at as at, pp.price_cents as cents
       from price_points pp join listings l on l.id = pp.listing_id
      where l.product_id = $1 and ${visibleListing('$3')} and pp.observed_at >= now() - make_interval(days => $2::int)
      order by pp.observed_at, pp.listing_id limit 20000`,
    [id, days, viewerId],
  );
  return { points: rows.map((r) => ({ listingId: r.listing_id, at: r.at.toISOString(), cents: r.cents })) };
}
