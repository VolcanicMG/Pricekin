import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { createBody, createEntry, listEntries } from '@/lib/manual/entries';
import { created } from '@/lib/wishlist/common';

/** v0.26: the caller's manual entries (private; never in the shared catalog). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => listEntries(session.userId));

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) =>
  created(await createEntry(session.userId, await body(req, createBody))),
);
