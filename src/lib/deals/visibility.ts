// A7 listing visibility: the single source; deals, search and wishlist all import it.

const IDENT = /^[a-z_][a-z0-9_]*$/;
const PLACEHOLDER = /^\$[1-9][0-9]*$/;
const COLUMN = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/**
 * v0.23: a listing others may ever see (30-day publication) and that may alert grabbers. Plain tracked listings
 * (`origin = 'track'`) always; an "Add this store" listing (`origin = 'attach'`) only when its retailer is admin-trusted
 * (`trusted_retailers`) or its own page's GTIN equals the product's trusted `gtin`. Otherwise it stays private to its
 * creator and trackers (a page author controls every field the match scored).
 * @param alias Alias of the `listings` row in the surrounding query (default `l`).
 * @returns A parenthesized boolean SQL expression.
 */
export function publishedListing(alias = 'l'): string {
  if (!IDENT.test(alias)) throw new Error('publishedListing: bad alias');
  return `(${alias}.origin = 'track'`
    + ` or exists (select 1 from app_settings ts where ts.key = 'trusted_retailers' and jsonb_typeof(ts.value) = 'array' and ts.value ? ${alias}.retailer)`
    + ` or exists (select 1 from products tp where tp.id = ${alias}.product_id and tp.gtin is not null and ${alias}.page_gtin is not null`
    + ` and lpad(tp.gtin, 14, '0') = lpad(${alias}.page_gtin, 14, '0')))`;
}

/**
 * A7 SQL predicate: a listing is visible to viewer V iff it is ≥30 days old and published (`publishedListing`), V
 * created it, or V tracks it.
 * Builds a fragment for your query. Both arguments are SQL placeholders/identifiers, never values (S3), and are checked.
 * @param viewer The viewer's user id as either a positional placeholder (`'$2'`) or a qualified column (`'w.user_id'`).
 * @param alias Alias of the `listings` row in the surrounding query (default `l`).
 * @returns A parenthesized boolean SQL expression.
 * @example query(`select … from listings l where l.product_id = $1 and ${visibleListing('$2')}`, [productId, viewerId])
 */
export function visibleListing(viewer: string, alias = 'l'): string {
  if (!(PLACEHOLDER.test(viewer) || COLUMN.test(viewer)) || !IDENT.test(alias)) throw new Error('visibleListing: bad viewer or alias');
  return `((${alias}.created_at <= now() - interval '30 days' and ${publishedListing(alias)}) or ${alias}.created_by = ${viewer}::uuid`
    + ` or exists (select 1 from listing_trackers t where t.listing_id = ${alias}.id and t.user_id = ${viewer}::uuid))`;
}
