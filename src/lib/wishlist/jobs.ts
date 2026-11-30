import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { arr, obj } from '@/lib/http/validate';
import { notifyMany, PUSH_JOB } from '@/lib/notify/notify';
import { sendPush } from '@/lib/notify/push';
import type { JobHandlers } from '@/lib/types';
import { uuid } from './common';
import { ITEM_UNSHARED_JOB } from './groups';
import { ITEM_REMOVED_JOB, TRACK_ITEM_JOB } from './items';
import { OCCASION_LIFECYCLE_JOB, runOccasionLifecycle } from './occasions';
import { REVEAL_REQUESTED_JOB } from './reveals';
import { trackUrl } from './seams';

const itemIds = obj({ itemIds: arr(uuid(), { max: 1000 }) }); // enqueueItemJob batches at 1000

/**
 * Sends one notification per (grabber, item) for grabs matching `where` (SQL over `g` and `i`).
 * Runs in the worker, after the owner's transaction committed, so it may read grabs (A3).
 */
async function notifyGrabbers(kind: 'item_removed' | 'item_unshared', ids: string[], where: string): Promise<void> {
  await tx(async (c) => {
    const rows = await query<{ user_id: string; item_id: string; title: string }>(
      `select g.user_id, i.id as item_id, i.title from grabs g join items i on i.id = g.item_id
        where i.id = any($1::uuid[]) and (${where}) order by i.id, g.user_id`,
      [ids],
      c,
    );
    for (const r of rows) await notifyMany(c, [r.user_id], kind, { itemId: r.item_id, title: r.title });
  });
}

/** wishlist job handlers, keyed by `jobs.kind`. Each validates its own payload. */
export const jobs: JobHandlers = {
  [ITEM_REMOVED_JOB]: async (p) => notifyGrabbers('item_removed', itemIds(p).itemIds, 'true'),

  // Only grabbers who can no longer see the item (it may have been re-shared since).
  [ITEM_UNSHARED_JOB]: async (p) =>
    notifyGrabbers(
      'item_unshared',
      itemIds(p).itemIds,
      `i.status <> 'removed' and not exists (select 1 from item_groups ig join group_members gm on gm.group_id = ig.group_id
                                              where ig.item_id = i.id and gm.user_id = g.user_id)`,
    ),

  [REVEAL_REQUESTED_JOB]: async (p) => {
    const { requestId } = obj({ requestId: uuid() })(p);
    await tx(async (c) => {
      const rows = await query<{ user_id: string; item_id: string; title: string }>(
        `select g.user_id, i.id as item_id, i.title from reveal_requests r
           join items i on i.id = r.item_id join grabs g on g.item_id = i.id
          where r.id = $1 and i.status <> 'removed'`,
        [requestId],
        c,
      );
      const first = rows[0];
      if (first) await notifyMany(c, rows.map((r) => r.user_id), 'reveal_requested', { requestId, itemId: first.item_id, title: first.title });
    });
  },

  [TRACK_ITEM_JOB]: async (p) => {
    const { itemId } = obj({ itemId: uuid() })(p);
    const [it] = await query<{ owner_id: string; url: string }>(
      `select owner_id, url from items where id = $1 and status <> 'removed' and url is not null and product_id is null`,
      [itemId],
    );
    if (!it) return;
    let productId: string;
    try {
      ({ productId } = await trackUrl(it.url, it.owner_id));
    } catch (err) {
      // a URL trackUrl refuses (e.g. a shortener saved before v0.15) never becomes trackable: done, no retries
      if (err instanceof HttpError && err.status === 400) {
        console.warn(JSON.stringify({ msg: 'track_item: URL refused, not tracking', itemId }));
        return;
      }
      throw err;
    }
    // Only if the URL is still the one we tracked.
    await query('update items set product_id = $2 where id = $1 and url = $3', [itemId, productId, it.url]);
  },

  [OCCASION_LIFECYCLE_JOB]: async () => {
    await runOccasionLifecycle(new Date());
  },

  [PUSH_JOB]: async (p, signal) => sendPush(obj({ id: uuid() })(p).id, signal),
};
