import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { myAsks, myReveals } from '@/lib/wishlist/reveals';

/** `?mine`: asks put to the caller as a grabber. `?asked`: the caller's own asks (names only once accepted). */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, { session }) => {
  const q = new URL(req.url).searchParams;
  if (q.has('mine') && !q.has('asked')) return myReveals(session.userId);
  if (q.has('asked') && !q.has('mine')) return myAsks(session.userId);
  throw new HttpError('bad_request', 400, 'expected ?mine or ?asked');
});
