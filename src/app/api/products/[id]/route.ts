import { getProductPage, productIdOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => getProductPage(productIdOr404(ctx.params.id), ctx.session.userId));
