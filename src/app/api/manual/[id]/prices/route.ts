import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { addPrice, deletePrice, priceAt, priceBody } from '@/lib/manual/entries';
import { created, idParam } from '@/lib/wishlist/common';

/** v0.26: record a price the user saw (observedAt defaults to now). */
export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return created(await addPrice(session.userId, id, await body(req, priceBody)));
});

/** `?at=<observedAt>`: remove one mistaken price. */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  await deletePrice(session.userId, id, priceAt(new URL(req.url).searchParams.get('at') ?? undefined, 'at'));
});
