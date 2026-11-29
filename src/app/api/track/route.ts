import { body, obj, url } from '@/lib/http/validate';
import { route } from '@/lib/http/route';
import { trackUrl } from '@/lib/ingest/track';

/** Track a retailer URL; first extract runs synchronously. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  const { url: u } = await body(req, obj({ url: url() }));
  const { productId, listingId, cleanedAffiliateTag } = await trackUrl(u, ctx.session.userId);
  return { productId, listingId, ...(cleanedAffiliateTag ? { cleanedAffiliateTag } : {}) };
});
