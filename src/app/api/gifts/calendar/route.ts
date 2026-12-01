import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { addDays, loadCalendar, MAX_RANGE_DAYS } from '@/lib/wishlist/calendar';
import { isoDate } from '@/lib/wishlist/common';

/** `?from=YYYY-MM-DD&to=YYYY-MM-DD` (inclusive, ≤400 days): the viewer's gifts calendar. Own items carry no grab or group data (A1). */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, { session }) => {
  const q = new URL(req.url).searchParams;
  const from = isoDate()(q.get('from'), 'from');
  const to = isoDate()(q.get('to'), 'to');
  if (to < from || addDays(from, MAX_RANGE_DAYS) < to) throw new HttpError('bad_request', 400, `to: must be on or after from, within ${MAX_RANGE_DAYS} days`);
  return loadCalendar(session.userId, from, to);
});
