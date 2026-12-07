import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Untrack only: the shared listing and its history stay. v0.30: the caller's "Add another store" links to it go too
 * (a store they added leaves their product pages).
 */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id)) throw new HttpError('not_found');
  await tx(async (c) => {
    const rows = await query('delete from listing_trackers where listing_id = $1 and user_id = $2 returning 1', [id, ctx.session.userId], c);
    if (!rows.length) throw new HttpError('not_found');
    await query('delete from user_store_links where listing_id = $1 and user_id = $2', [id, ctx.session.userId], c);
  });
});
