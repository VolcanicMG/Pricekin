import { body, obj, opt, str, url } from '@/lib/http/validate';
import { route } from '@/lib/http/route';
import { productIdOr404 } from '@/lib/deals/product';
import { trackUrl } from '@/lib/ingest/track';
import { attachListing } from '@/lib/search/compare';

/**
 * Track a retailer URL; never fetches; the worker's first check fills it in. v0.23: with `productId` ("Add this
 * store" from Compare stores) the URL is checked now, must match that product (exact/likely) and is attached to it.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  const { url: u, productId } = await body(req, obj({ url: url(), productId: opt(str({ min: 1, max: 64 })) }));
  const r = productId
    ? await attachListing(u, productIdOr404(productId), ctx.session.userId, ctx.ipPrefix, req.signal)
    : await trackUrl(u, ctx.session.userId);
  return { productId: r.productId, listingId: r.listingId, ...(r.cleanedAffiliateTag ? { cleanedAffiliateTag: true } : {}) };
});
