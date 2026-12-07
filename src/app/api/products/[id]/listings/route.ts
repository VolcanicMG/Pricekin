import { productIdOr404 } from '@/lib/deals/product';
import { resolveProductId } from '@/lib/deals/stats';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, obj, url } from '@/lib/http/validate';
import { trackUrl } from '@/lib/ingest/track';

/**
 * v0.30 "Add another store": track a pasted link as another store for this product (the user says it's the same
 * thing). Normal ingest (R1 cleaning, caps, worker check); the listing is `user_attached`, so A7 shows it only to its
 * creator and trackers. A link that is already a different product is a 409.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  const id = await resolveProductId(productIdOr404(ctx.params.id));
  const b = await body(req, obj({ url: url() }));
  if (!(await query('select 1 from products where id = $1', [id])).length) throw new HttpError('not_found');
  const r = await trackUrl(b.url, ctx.session.userId, id);
  return { listingId: r.listingId, ...(r.cleanedAffiliateTag ? { cleanedAffiliateTag: true } : {}) };
});
