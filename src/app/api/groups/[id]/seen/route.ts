import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { markGroupSeen } from '@/lib/wishlist/items';

/** v0.32: the caller opened this group, so its gifts stop counting as new for them (404 unless a member). */
export const POST = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await markGroupSeen(session.userId, idParam(params.id));
});
