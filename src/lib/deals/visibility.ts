// A7 listing visibility: the single source; deals, search and wishlist all import it.

const IDENT = /^[a-z_][a-z0-9_]*$/;
const PLACEHOLDER = /^\$[1-9][0-9]*$/;

/**
 * A7 SQL predicate: a listing is visible to viewer V iff it is ≥30 days old, V created it, or V tracks it.
 * Builds a fragment for your query; pass the viewer's user id as the parameter at `viewerParam`.
 * Both arguments are SQL identifiers/placeholders, never values (S3), and are checked.
 * @param viewerParam Positional placeholder holding the viewer's user id, e.g. `'$2'`.
 * @param alias Alias of the `listings` row in the surrounding query (default `l`).
 * @returns A parenthesized boolean SQL expression.
 * @example query(`select … from listings l where l.product_id = $1 and ${visibleListing('$2')}`, [productId, viewerId])
 */
export function visibleListing(viewerParam: string, alias = 'l'): string {
  if (!PLACEHOLDER.test(viewerParam) || !IDENT.test(alias)) throw new Error('visibleListing: bad placeholder or alias');
  return `(${alias}.created_at <= now() - interval '30 days' or ${alias}.created_by = ${viewerParam}::uuid`
    + ` or exists (select 1 from listing_trackers t where t.listing_id = ${alias}.id and t.user_id = ${viewerParam}::uuid))`;
}
