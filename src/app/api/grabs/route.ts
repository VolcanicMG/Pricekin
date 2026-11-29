import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { myGrabs } from '@/lib/wishlist/grabs';

/** `?mine`: the caller's shopping list. */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, { session }) => {
  if (!new URL(req.url).searchParams.has('mine')) throw new HttpError('bad_request', 400, 'expected ?mine');
  return myGrabs(session.userId);
});
