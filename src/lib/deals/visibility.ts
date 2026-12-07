// A7 listing visibility: the single source; deals and wishlist both import it.

const IDENT = /^[a-z_][a-z0-9_]*$/;
const PLACEHOLDER = /^\$[1-9][0-9]*$/;
const COLUMN = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/**
 * A7 SQL predicate: a listing is visible to viewer V iff it is ≥30 days old, V
 * created it, or V tracks it. v0.30: a user-attached listing ("Add another store") is never published by age.
 * Builds a fragment for your query. Both arguments are SQL placeholders/identifiers, never values (S3), and are checked.
 * @param viewer The viewer's user id as either a positional placeholder (`'$2'`) or a qualified column (`'w.user_id'`).
 * @param alias Alias of the `listings` row in the surrounding query (default `l`).
 * @returns A parenthesized boolean SQL expression.
 * @example query(`select … from listings l where l.product_id = $1 and ${visibleListing('$2')}`, [productId, viewerId])
 */
export function visibleListing(viewer: string, alias = 'l'): string {
  if (!(PLACEHOLDER.test(viewer) || COLUMN.test(viewer)) || !IDENT.test(alias)) throw new Error('visibleListing: bad viewer or alias');
  return `((${alias}.created_at <= now() - interval '30 days' and not ${alias}.user_attached) or ${alias}.created_by = ${viewer}::uuid`
    + ` or exists (select 1 from listing_trackers t where t.listing_id = ${alias}.id and t.user_id = ${viewer}::uuid))`;
}
