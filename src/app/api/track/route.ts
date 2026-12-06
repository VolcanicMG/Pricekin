import { body, obj, url } from '@/lib/http/validate';
import { route } from '@/lib/http/route';
import { trackUrl } from '@/lib/ingest/track';

/** Track a retailer URL; never fetches; the worker's first check fills it in. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  const r = await trackUrl((await body(req, obj({ url: url() }))).url, ctx.session.userId);
  return { productId: r.productId, listingId: r.listingId, ...(r.cleanedAffiliateTag ? { cleanedAffiliateTag: true } : {}) };
});
