import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { recheckListing } from '@/lib/ingest/check';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** v0.18 "Check again" for an `unsupported` listing: its trackers or an admin; anyone else 404. Amazon pages we don't read (v0.22) 409. */
export const POST = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id)) throw new HttpError('not_found');
  await recheckListing(id, ctx.session);
});
