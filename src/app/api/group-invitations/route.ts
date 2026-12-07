import { route } from '@/lib/http/route';
import { myInvitations } from '@/lib/wishlist/invitations';

/** v0.28: group invitations waiting for the caller. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => myInvitations(session.userId));
