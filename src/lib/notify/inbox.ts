import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { arr, bool, obj, opt } from '@/lib/http/validate';
import type { Notification } from '@/lib/types';
import { uuid } from '@/lib/wishlist/common';

const LIMIT = 100;

/** POST /api/notifications/read: either `{ ids }` or `{ all: true }`. */
export const readBody = obj({ ids: opt(arr(uuid(), { max: LIMIT })), all: opt(bool()) });

/** The caller's latest notifications, newest first. */
export async function listNotifications(userId: string): Promise<Notification[]> {
  const rows = await query<{ id: string; kind: Notification['kind']; payload: Notification['payload']; created_at: Date; read_at: Date | null }>(
    `select id, kind, payload, created_at, read_at from notifications where user_id = $1
      order by created_at desc, id desc limit ${LIMIT}`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, payload: r.payload, createdAt: r.created_at.toISOString(), readAt: r.read_at?.toISOString() ?? null }) as Notification);
}

/** Marks the caller's notifications read. */
export async function markRead(userId: string, b: { ids?: string[]; all?: boolean }): Promise<void> {
  if (!b.ids === (b.all !== true)) throw new HttpError('bad_request', 400, 'expected ids or all');
  await query(
    `update notifications set read_at = now() where user_id = $1 and read_at is null and ($2::boolean or id = any($3::uuid[]))`,
    [userId, b.all === true, b.ids ?? []],
  );
}
