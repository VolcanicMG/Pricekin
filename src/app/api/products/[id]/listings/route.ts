import { productIdOr404 } from '@/lib/deals/product';
import { resolveProductId } from '@/lib/deals/stats';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, obj, url } from '@/lib/http/validate';
import { trackUrl } from '@/lib/ingest/track';

/**
 * v0.30 "Add another store": the caller says this link sells this product. The link is tracked exactly as
 * `POST /api/track` would (it creates or joins the listing wherever its product is; the listing is never moved), and a
 * `user_store_links` row puts it on this product's page and deal stats for the caller alone. The answer is the same
 * whatever product the listing already belongs to.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  const id = await resolveProductId(productIdOr404(ctx.params.id));
  const b = await body(req, obj({ url: url() }));
  if (!(await query('select 1 from products where id = $1', [id])).length) throw new HttpError('not_found');
  const r = await trackUrl(b.url, ctx.session.userId);
  await query('insert into user_store_links (user_id, product_id, listing_id) values ($1, $2, $3) on conflict do nothing', [ctx.session.userId, id, r.listingId]);
  return { listingId: r.listingId, ...(r.cleanedAffiliateTag ? { cleanedAffiliateTag: true } : {}) };
});
