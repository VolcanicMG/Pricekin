import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Untrack only: the shared listing and its history stay. v0.30: a store the caller added to a product ("Add another
 * store", `user_attached`) that nobody else tracks goes with it, so it leaves their product page too.
 */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id)) throw new HttpError('not_found');
  await tx(async (c) => {
    const rows = await query('delete from listing_trackers where listing_id = $1 and user_id = $2 returning 1', [id, ctx.session.userId], c);
    if (!rows.length) throw new HttpError('not_found');
    await query(
      `delete from listings l where l.id = $1 and l.user_attached and l.created_by = $2
         and not exists (select 1 from listing_trackers t where t.listing_id = l.id)`,
      [id, ctx.session.userId],
      c,
    );
  });
});
