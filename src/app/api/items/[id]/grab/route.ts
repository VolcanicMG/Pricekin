import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { created, idParam, optionalBody } from '@/lib/wishlist/common';
import { grab, grabBody, ungrab, updateGrab, updateGrabBody } from '@/lib/wishlist/grabs';

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return created(await grab(session.userId, id, await optionalBody(req, grabBody)));
});

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return updateGrab(session.userId, id, await body(req, updateGrabBody));
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await ungrab(session.userId, idParam(params.id));
});
