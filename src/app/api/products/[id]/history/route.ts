import { getPriceHistory, productIdOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { int, obj, opt } from '@/lib/http/validate';

const query = obj({ days: opt(int({ min: 1, max: 365 })) });

export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  const id = productIdOr404(ctx.params.id);
  const { days } = query(Object.fromEntries(new URL(req.url).searchParams));
  return getPriceHistory(id, days ?? 90, ctx.session.userId);
});
