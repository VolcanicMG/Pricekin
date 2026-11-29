import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { idParam, notFound } from '@/lib/wishlist/common';
import { memberItem, ownerItem, removeItem, updateItem, updateItemBody } from '@/lib/wishlist/items';

/** Owner → `OwnerItem` (never reads grabs, A1); a member who can see it → `MemberItem`; anyone else → 404. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => {
  const id = idParam(params.id);
  const item = (await ownerItem(session.userId, id)) ?? (await memberItem(session.userId, id));
  if (!item) throw notFound();
  return item;
});

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return updateItem(session.userId, id, await body(req, updateItemBody));
});

/** Soft delete; 204 whatever the grab state (A3). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, { session, params }) => {
  await removeItem(session.userId, idParam(params.id));
});
