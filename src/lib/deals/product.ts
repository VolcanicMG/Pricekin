import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { AMAZON_RETAILER, amazonAsin, camelUrlForAsin, vouchedUrl } from '@/lib/ingest/cleanUrl';
import type { FailReason, ListingStatus, PriceHistory, ProductPage } from '@/lib/types';
import { getDealStats, resolveProductId } from './stats';
import { listingOnProduct, visibleListing } from './visibility';

const ASIN = /^[A-Z0-9]{10}$/;

/**
 * camelcamelcamel link for the first Amazon listing with a valid ASIN (from `external_id`, else the URL path).
 * Plain outbound link only; Pricekin never fetches it. Callers pass only listings visible to the viewer (A7).
 */
export function externalHistoryFor(listings: { retailer: string; url: string; external_id: string | null }[]): ProductPage['externalHistory'] {
  for (const l of listings) {
    if (!AMAZON_RETAILER.test(l.retailer)) continue;
    const id = l.external_id?.toUpperCase() ?? '';
    const asin = ASIN.test(id) ? id : amazonAsin(l.url);
    const url = asin ? camelUrlForAsin(l.retailer, asin) : null;
    if (url) return { label: 'camelcamelcamel', url };
  }
  return null;
}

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
  const ls = await query<{ id: string; retailer: string; url: string; external_id: string | null; status: ListingStatus; had_affiliate_tag: boolean; price_cents: number | null; in_stock: boolean | null; last_checked_at: Date | null; fail_reason: FailReason | null; has_page_price: boolean; added_by_you: boolean }>(
    `select l.id, l.retailer, l.url, l.external_id, l.status, l.had_affiliate_tag, pp.price_cents, pp.in_stock, l.last_checked_at, l.fail_reason,
            exists (select 1 from price_points x where x.listing_id = l.id) as has_page_price,
            exists (select 1 from user_store_links s where s.user_id = $2::uuid and s.product_id = $1::uuid and s.listing_id = l.id) as added_by_you
       from listings l left join lateral (
         select price_cents, in_stock from price_points where listing_id = l.id order by observed_at desc limit 1) pp on true
      where ${listingOnProduct('$1', '$2')} and ${visibleListing('$2')} order by l.retailer, l.created_at, l.id`,
    [id, viewerId],
  );
  return {
    id: p.id, title: p.title, brand: p.brand, category: p.category, gtin: p.gtin, model: p.model,
    unitQty: p.unit_qty == null ? null : Number(p.unit_qty), unitKind: p.unit_kind, imageId: p.image_id,
    listings: ls.map((l) => ({
      // R1: only a successful page check vouches for the URL
      id: l.id, retailer: l.retailer, url: vouchedUrl({ url: l.url, status: l.status, hasPrice: l.has_page_price }), status: l.status, hadAffiliateTag: l.had_affiliate_tag,
      currentCents: l.price_cents, inStock: l.in_stock, lastCheckedAt: l.last_checked_at?.toISOString() ?? null,
      failReason: l.status === 'ok' ? null : l.fail_reason,
      ...(l.added_by_you ? { addedByYou: true as const } : {}),
    })),
    externalHistory: externalHistoryFor(ls),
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
      where ${listingOnProduct('$1', '$3')} and ${visibleListing('$3')} and pp.observed_at >= now() - make_interval(days => $2::int)
      order by pp.observed_at, pp.listing_id limit 20000`,
    [id, days, viewerId],
  );
  return { points: rows.map((r) => ({ listingId: r.listing_id, at: r.at.toISOString(), cents: r.cents })) };
}
