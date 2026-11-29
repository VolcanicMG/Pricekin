import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { myReveals } from '@/lib/wishlist/reveals';

/** `?mine`: reveal requests the caller (as a grabber) can answer or has answered. */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, { session }) => {
  if (!new URL(req.url).searchParams.has('mine')) throw new HttpError('bad_request', 400, 'expected ?mine');
  return myReveals(session.userId);
});
