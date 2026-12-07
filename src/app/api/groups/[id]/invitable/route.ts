import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { invitableUsers } from '@/lib/wishlist/invitations';

/** v0.28: instance admins who administer the group get a picker of active accounts; anyone else 404. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) =>
  invitableUsers(session.userId, session.role, idParam(params.id)),
);
