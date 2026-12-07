import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { cancelInvitation } from '@/lib/wishlist/invitations';

/** v0.28: a group admin cancels a pending invitation (404 otherwise). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await cancelInvitation(session.userId, idParam(params.id), idParam(params.invitationId));
});
