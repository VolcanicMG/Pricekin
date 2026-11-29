import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { created, idParam } from '@/lib/wishlist/common';
import { createItem, createItemBody, memberItems, ownerItems } from '@/lib/wishlist/items';

/** `?owner=me` → the caller's items (A1, no grab data); `?group=:id` → a group's items per the view matrix. */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, { session }) => {
  const q = new URL(req.url).searchParams;
  const owner = q.get('owner');
  const group = q.get('group');
  if (owner === 'me' && group === null) return ownerItems(session.userId);
  if (group !== null && owner === null) return memberItems(session.userId, idParam(group));
  throw new HttpError('bad_request', 400, 'expected ?owner=me or ?group=<id>');
});

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) =>
  created(await createItem(session.userId, await body(req, createItemBody))),
);
