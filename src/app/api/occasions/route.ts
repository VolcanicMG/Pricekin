import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { created } from '@/lib/wishlist/common';
import { createOccasion, createOccasionBody, listOccasions } from '@/lib/wishlist/occasions';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => listOccasions(session.userId));

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) =>
  created(await createOccasion(session.userId, await body(req, createOccasionBody))),
);
