// A7 listing visibility: the single source; deals and wishlist both import it.

const IDENT = /^[a-z_][a-z0-9_]*$/;
const PLACEHOLDER = /^\$[1-9][0-9]*$/;
const COLUMN = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/**
 * A7 SQL predicate: a listing is visible to viewer V iff it is ≥30 days old, V
 * created it, or V tracks it.
 * Builds a fragment for your query. Both arguments are SQL placeholders/identifiers, never values (S3), and are checked.
 * @param viewer The viewer's user id as either a positional placeholder (`'$2'`) or a qualified column (`'w.user_id'`).
 * @param alias Alias of the `listings` row in the surrounding query (default `l`).
 * @returns A parenthesized boolean SQL expression.
 * @example query(`select … from listings l where l.product_id = $1 and ${visibleListing('$2')}`, [productId, viewerId])
 */
export function visibleListing(viewer: string, alias = 'l'): string {
  if (!(PLACEHOLDER.test(viewer) || COLUMN.test(viewer)) || !IDENT.test(alias)) throw new Error('visibleListing: bad viewer or alias');
  return `((${alias}.created_at <= now() - interval '30 days') or ${alias}.created_by = ${viewer}::uuid`
    + ` or exists (select 1 from listing_trackers t where t.listing_id = ${alias}.id and t.user_id = ${viewer}::uuid))`;
}

/**
 * v0.30 SQL predicate: listing `alias` is one of product `product`'s listings for viewer V: the product's own, or one
 * V linked to it with "Add another store" (`user_store_links`, V's alone). Combine with {@link visibleListing}; both
 * arguments are placeholders/qualified columns, checked like it.
 * @example `where ${listingOnProduct('$1', '$2')} and ${visibleListing('$2')}`
 */
export function listingOnProduct(product: string, viewer: string, alias = 'l'): string {
  for (const x of [product, viewer]) if (!(PLACEHOLDER.test(x) || COLUMN.test(x))) throw new Error('listingOnProduct: bad placeholder');
  if (!IDENT.test(alias)) throw new Error('listingOnProduct: bad alias');
  return `(${alias}.product_id = ${product}::uuid or exists (select 1 from user_store_links s`
    + ` where s.user_id = ${viewer}::uuid and s.product_id = ${product}::uuid and s.listing_id = ${alias}.id))`;
}
