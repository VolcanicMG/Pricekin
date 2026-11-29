import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { deleteWatch, putWatch, putWatchBody } from '@/lib/wishlist/watches';
import { idParam } from '@/lib/wishlist/common';

export const PUT = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const productId = idParam(params.productId);
  return putWatch(session.userId, productId, (await body(req, putWatchBody)).targetPriceCents);
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await deleteWatch(session.userId, idParam(params.productId));
});
