import { route } from '@/lib/http/route';
import { body, obj, oneOf } from '@/lib/http/validate';
import { idParam } from '@/lib/wishlist/common';
import { removeMember, setMemberRole } from '@/lib/wishlist/groups';

/** `me` = the caller. */
const target = (v: string | undefined, me: string) => (v === 'me' ? me : idParam(v));

const roleBody = obj({ role: oneOf(['admin', 'member'] as const) });

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const groupId = idParam(params.id);
  const userId = target(params.userId, session.userId);
  return setMemberRole(session.userId, groupId, userId, (await body(req, roleBody)).role);
});

/** Leave (`me`) or remove a member (group admins). Always 204 the same way (A3). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await removeMember(session.userId, idParam(params.id), target(params.userId, session.userId));
});
