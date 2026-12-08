import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { arr, obj } from '@/lib/http/validate';
import { notifyMany, PUSH_JOB } from '@/lib/notify/notify';
import { sendPush } from '@/lib/notify/push';
import type { JobHandlers } from '@/lib/types';
import { uuid } from './common';
import { ITEM_UNSHARED_JOB } from './groups';
import { ITEM_ADDED_JOB, ITEM_REMOVED_JOB, TRACK_ITEM_JOB } from './items';
import { OCCASION_LIFECYCLE_JOB, runOccasionLifecycle } from './occasions';
import { refreshItemType } from './itemType';
import { runOccasionReminders } from './reminders';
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

  // v0.32: one notification per fellow member, naming the first of the new groups they share; only while the item
  // is still active and still shared there. Never the owner; suspended/pending members are skipped (deleted: notifyMany).
  [ITEM_ADDED_JOB]: async (p) => {
    const { itemId, groupIds } = obj({ itemId: uuid(), groupIds: arr(uuid(), { max: 100 }) })(p);
    const rows = await query<{ user_id: string; title: string; owner_id: string; owner_name: string; group_id: string; group_name: string }>(
      `select distinct on (gm.user_id) gm.user_id, i.title, i.owner_id, ou.display_name as owner_name, g.id as group_id, g.name as group_name
         from items i
         join users ou on ou.id = i.owner_id
         join item_groups ig on ig.item_id = i.id and ig.group_id = any($2::uuid[])
         join groups g on g.id = ig.group_id
         join group_members gm on gm.group_id = g.id and gm.user_id <> i.owner_id
         join users m on m.id = gm.user_id and m.status = 'active'
        where i.id = $1 and i.status = 'active'
        order by gm.user_id, g.name, g.id`,
      [itemId, groupIds],
    );
    if (!rows.length) return;
    await tx(async (c) => {
      for (const r of rows) {
        await notifyMany(c, [r.user_id], 'item_added', {
          itemId, title: r.title, owner: { id: r.owner_id, displayName: r.owner_name }, groupId: r.group_id, groupName: r.group_name,
        });
      }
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
      // v0.18: at the tracking limit the item shows a quiet note (`OwnerItem.trackNote`); "Track now" re-queues
      if (err instanceof HttpError && err.code === 'track_limit') return;
      throw err;
    }
    // Only if the URL is still the one we tracked.
    const linked = await query('update items set product_id = $2 where id = $1 and url = $3 returning id', [itemId, productId, it.url]);
    // v0.16: the product's category now outranks a title guess (never the owner's own choice).
    if (linked.length) await refreshItemType(itemId);
  },


  [OCCASION_LIFECYCLE_JOB]: async () => {
    const now = new Date();
    await runOccasionLifecycle(now);
    await runOccasionReminders(now);
  },

  [PUSH_JOB]: async (p, signal) => sendPush(obj({ id: uuid() })(p).id, signal),
};
