import { productIdOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { body, obj } from '@/lib/http/validate';
import { requestStoreSearch, storeSearchStatus } from '@/lib/ingest/findStores';

/** v0.31: whether "Find other stores" shows (admin turned it on and set a key), lookups left today, the caller's latest one here. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => storeSearchStatus(productIdOr404(ctx.params.id), ctx.session.userId));

/** v0.31: start an AI store lookup (worker job; any signed-in member; daily caps). Off → 404. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => {
  if ((await req.clone().text()).trim()) await body(req, obj({}));
  return requestStoreSearch(productIdOr404(ctx.params.id), ctx.session.userId);
});
