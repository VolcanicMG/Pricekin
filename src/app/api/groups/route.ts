import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';
import { created } from '@/lib/wishlist/common';
import { createGroup, listGroups } from '@/lib/wishlist/groups';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => listGroups(session.userId));

const createBody = obj({ name: str({ min: 1, max: 100 }) });

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) =>
  created(await createGroup(session.userId, (await body(req, createBody)).name)),
);
