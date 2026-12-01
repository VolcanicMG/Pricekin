import { query } from '@/lib/db';

/**
 * `catalog.image_sweep` (hourly, v0.17): deletes `product_images` no product and no open suggestion references, once
 * they are over an hour old (so a just-stored image isn't swept before its card or product points at it). Batched.
 * @returns How many rows were deleted.
 */
export async function sweepOrphanImages(o: { batch?: number; maxBatches?: number; signal?: AbortSignal } = {}): Promise<number> {
  const batch = o.batch ?? 500;
  let total = 0;
  for (let i = 0; i < (o.maxBatches ?? 20) && !o.signal?.aborted; i++) {
    const rows = await query(
      `delete from product_images where id in (
         select pi.id from product_images pi
          where pi.created_at < now() - interval '1 hour'
            and not exists (select 1 from products p where p.image_id = pi.id)
            and not exists (select 1 from saved_search_suggestions g where g.image_id = pi.id and g.status = 'new')
          limit $1 for update skip locked)
       returning id`,
      [batch],
    );
    total += rows.length;
    if (rows.length < batch) break;
  }
  return total;
}
