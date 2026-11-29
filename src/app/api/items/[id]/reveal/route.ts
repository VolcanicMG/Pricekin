import { route } from '@/lib/http/route';
import { created, idParam } from '@/lib/wishlist/common';
import { getOwnerReveal, requestReveal } from '@/lib/wishlist/reveals';

/** Owner: latest reveal request with accepted names only (A2), or null. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => getOwnerReveal(session.userId, idParam(params.id)));

/** Owner asks who grabbed it: ≤1 per item per 30 days; same response whatever the grab state. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, { session, params }) =>
  created(await requestReveal(session.userId, idParam(params.id))),
);
