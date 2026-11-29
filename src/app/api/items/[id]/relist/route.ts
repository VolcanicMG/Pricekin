import { route } from '@/lib/http/route';
import { created, idParam, optionalBody } from '@/lib/wishlist/common';
import { relistBody, relistItem } from '@/lib/wishlist/items';

/** Clone a past item into a fresh row with no grabs (A6). Body optional: `{ occasionId? }`. */
export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return created(await relistItem(session.userId, id, await optionalBody(req, relistBody)));
});
