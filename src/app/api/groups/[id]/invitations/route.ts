import { email } from '@/lib/auth/fields';
import { route } from '@/lib/http/route';
import { body, obj, opt } from '@/lib/http/validate';
import { idParam, uuid } from '@/lib/wishlist/common';
import { inviteUser, listGroupInvitations } from '@/lib/wishlist/invitations';

/** v0.28: pending invitations of existing accounts (group admins; anyone else 404). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => listGroupInvitations(session.userId, idParam(params.id)));

const Invite = obj({ email: opt(email), userId: opt(uuid()) });

/** v0.28: invite an existing account by exact email (or, for instance admins, by picked user id). `expensive` tier bounds lookups. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session, params, ipPrefix }) => {
  const groupId = idParam(params.id);
  return inviteUser({ userId: session.userId, role: session.role }, groupId, await body(req, Invite), ipPrefix);
});
