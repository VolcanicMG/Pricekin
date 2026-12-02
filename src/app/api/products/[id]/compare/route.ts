import { productIdOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { compareStores } from '@/lib/search/compare';

/**
 * v0.23 "Compare stores": the same product at other stores (SearXNG + our page checks). POST only (H5), so a shared
 * link never spends budget; expensive tier + the web-search daily share. 404 when web search is off or the product isn't visible.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session, params }) => compareStores(productIdOr404(params.id), session.userId, req.signal));
