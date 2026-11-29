import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';
import { idParam } from '@/lib/wishlist/common';
import { deleteGroup, getGroup, renameGroup } from '@/lib/wishlist/groups';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => getGroup(session.userId, idParam(params.id)));

const patchBody = obj({ name: str({ min: 1, max: 100 }) });

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return renameGroup(session.userId, id, (await body(req, patchBody)).name);
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await deleteGroup(session.userId, idParam(params.id));
});
