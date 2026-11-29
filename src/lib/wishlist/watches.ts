import 'server-only';
import { pool, query, type Db } from '@/lib/db';
import { int, nullable, obj } from '@/lib/http/validate';
import type { Watch } from '@/lib/types';
import { isFkViolation, notFound } from './common';

export const putWatchBody = obj({ targetPriceCents: nullable(int({ min: 0, max: 1_000_000_000 })) });

type Row = { product_id: string; title: string; image_id: string | null; target_price_cents: number | null; armed: boolean; created_at: Date; source_search_id: string | null };
const toWatch = (r: Row): Watch => ({
  productId: r.product_id,
  title: r.title,
  imageId: r.image_id,
  targetPriceCents: r.target_price_cents,
  armed: r.armed,
  createdAt: r.created_at.toISOString(),
  sourceSearchId: r.source_search_id,
});

/** The caller's explicit watches. Implicit grabber watches are never listed (A7). */
export async function listWatches(userId: string): Promise<Watch[]> {
  return (
    await query<Row>(
      `select w.product_id, p.title, p.image_id, w.target_price_cents, w.armed, w.created_at, w.source_search_id
         from watches w join products p on p.id = w.product_id
        where w.user_id = $1 order by w.created_at, w.product_id`,
      [userId],
    )
  ).map(toWatch);
}

/**
 * v0.8 `UpsertWatch` seam. A user call (no `sourceSearchId`) creates or retargets the watch, re-arms it
 * and makes it the user's own (clears `source_search_id`). A saved-search call only creates a missing watch, never overwriting the user's own.
 * Throws 404 for an unknown product.
 */
export async function upsertWatch(
  userId: string,
  productId: string,
  targetCents: number | null,
  sourceSearchId: string | null = null,
  db: Db = pool,
): Promise<void> {
  try {
    await query(
      `insert into watches (user_id, product_id, target_price_cents, source_search_id) values ($1, $2, $3, $4)
       on conflict (user_id, product_id) do update
         set target_price_cents = excluded.target_price_cents, armed = true, source_search_id = null
         where $4::uuid is null`,
      [userId, productId, targetCents, sourceSearchId],
      db,
    );
  } catch (err) {
    if (isFkViolation(err)) throw notFound();
    throw err;
  }
}

/** PUT /api/watches/:productId: upsert, then return the row. */
export async function putWatch(userId: string, productId: string, targetPriceCents: number | null): Promise<Watch> {
  await upsertWatch(userId, productId, targetPriceCents);
  const [r] = await query<Row>(
    `select w.product_id, p.title, p.image_id, w.target_price_cents, w.armed, w.created_at, w.source_search_id
       from watches w join products p on p.id = w.product_id where w.user_id = $1 and w.product_id = $2`,
    [userId, productId],
  );
  return toWatch(r!);
}

export async function deleteWatch(userId: string, productId: string): Promise<void> {
  await query('delete from watches where user_id = $1 and product_id = $2', [userId, productId]);
}
