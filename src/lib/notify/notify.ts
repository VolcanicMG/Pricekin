import 'server-only';
import { pool, query, type Db } from '@/lib/db';
import type { NotificationKind, NotificationPayloads } from '@/lib/types';

/** Job kind that delivers one notification as web push (N1). */
export const PUSH_JOB = 'notify.push';

/**
 * Queues a worker job on `db` (pass the transaction's client so it commits atomically, A3).
 * @param kind A job kind registered in `src/lib/wishlist/jobs.ts`.
 * @param payload JSON payload; the handler re-validates it.
 * @param runAt When it may run; default now.
 */
export async function enqueue(db: Db, kind: string, payload: unknown, runAt: Date | null = null): Promise<void> {
  await query('insert into jobs (kind, payload, run_at) values ($1, $2, coalesce($3, now()))', [kind, JSON.stringify(payload), runAt], db);
}

/**
 * Inserts one notification per user and queues a push job for those with a push subscription.
 * Payload types are per kind; owner-bound kinds never carry grab info (A7) by type.
 * @param db Run inside the caller's transaction when the notification must commit with it.
 * @param userIds Recipients (deduplicated here).
 */
export async function notifyMany<K extends NotificationKind>(db: Db, userIds: readonly string[], kind: K, payload: NotificationPayloads[K]): Promise<void> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  await query(
    `with n as (
       insert into notifications (user_id, kind, payload)
       select u, $2, $3::jsonb from unnest($1::uuid[]) u
        where not exists (select 1 from users x where x.id = u and x.status = 'deleted')  -- v0.29: nobody notifies a deleted account
       returning id, user_id
     )
     insert into jobs (kind, payload)
     select $4, jsonb_build_object('id', n.id) from n
      where exists (select 1 from push_subscriptions p where p.user_id = n.user_id)`,
    [ids, kind, JSON.stringify(payload), PUSH_JOB],
    db,
  );
}

/**
 * v0.8 `Notify` seam: one notification + push job for one user.
 * @param db The caller's transaction client; defaults to the pool.
 */
export async function notify<K extends NotificationKind>(userId: string, kind: K, payload: NotificationPayloads[K], db: Db = pool): Promise<void> {
  await notifyMany(db, [userId], kind, payload);
}

const ITEM_BATCH = 1000;
const SETTLE_MS = 60_000;

/**
 * Queues a grabber-notification job (`{ itemIds }`) in ≤1000-id batches, run 1 min later so a grab
 * racing the owner's change has committed by the time the worker reads grabs (A3).
 */
export async function enqueueItemJob(db: Db, kind: string, itemIds: readonly string[]): Promise<void> {
  const runAt = new Date(Date.now() + SETTLE_MS);
  for (let i = 0; i < itemIds.length; i += ITEM_BATCH) await enqueue(db, kind, { itemIds: itemIds.slice(i, i + ITEM_BATCH) }, runAt);
}
