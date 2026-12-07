import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { deleteEntry, getEntryPage, patchBody, updateEntry } from '@/lib/manual/entries';
import { idParam } from '@/lib/wishlist/common';

/** v0.26: one of the caller's manual entries; anyone else's is 404 (H9). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => getEntryPage(session.userId, idParam(params.id)));

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return updateEntry(session.userId, id, await body(req, patchBody));
});

/** Hard delete (prices cascade). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await deleteEntry(session.userId, idParam(params.id));
});
