import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Untrack only: the shared listing and its history stay. */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id)) throw new HttpError('not_found');
  const rows = await query('delete from listing_trackers where listing_id = $1 and user_id = $2 returning 1', [id, ctx.session.userId]);
  if (!rows.length) throw new HttpError('not_found');
});
