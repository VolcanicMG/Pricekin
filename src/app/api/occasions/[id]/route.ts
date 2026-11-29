import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { idParam } from '@/lib/wishlist/common';
import { deleteOccasion, getOccasion, updateOccasion, updateOccasionBody } from '@/lib/wishlist/occasions';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => getOccasion(session.userId, idParam(params.id)));

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return updateOccasion(session.userId, id, await body(req, updateOccasionBody));
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await deleteOccasion(session.userId, idParam(params.id));
});
