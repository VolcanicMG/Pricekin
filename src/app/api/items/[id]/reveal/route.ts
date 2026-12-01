import { route } from '@/lib/http/route';
import { created, idParam } from '@/lib/wishlist/common';
import { askReveal } from '@/lib/wishlist/reveals';

/**
 * v0.16 A2: a fellow member asks the solo grabber "who's getting this?". The owner always gets 404.
 * One ask per asker per item per 30 days (pending or declined alike).
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, { session, params }) =>
  created(await askReveal(session.userId, idParam(params.id))),
);
