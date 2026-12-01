import { query } from '@/lib/db';
import { downloadImage, ImageRejected, storeImage, type ImageFetch } from '@/lib/images/store';
import { sweepOrphanImages } from '@/lib/images/sweep';
import type { JobHandler, JobHandlers } from '@/lib/types';
import { jobs as savedSearchJobs } from '@/lib/savedSearch/jobs';
import { BlockedError, GoneError } from './errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `catalog.image` handler (S2): downloads `{ productId, url }` and sets `products.image_id` if unset.
 * Permanent problems (blocked, gone, not an acceptable image) end the job quietly; anything else throws and retries.
 * @param fetch Injected fetch (politeFetch in production).
 */
export function imageJob(fetch: ImageFetch): JobHandler {
  return async (payload, signal) => {
    const p = payload as { productId?: unknown; url?: unknown } | null;
    if (typeof p?.productId !== 'string' || !UUID.test(p.productId) || typeof p.url !== 'string' || !/^https?:\/\//i.test(p.url)) {
      throw new Error('catalog.image: bad payload');
    }
    const [prod] = await query<{ image_id: string | null }>('select image_id from products where id = $1', [p.productId]);
    if (!prod || prod.image_id) return;
    try {
      const id = await storeImage(await downloadImage(p.url, fetch, signal));
      await query('update products set image_id = $2 where id = $1 and image_id is null', [p.productId, id]);
    } catch (err) {
      if (err instanceof ImageRejected || err instanceof BlockedError || err instanceof GoneError) return;
      throw err;
    }
  };
}

/** catalog job handlers, keyed by `jobs.kind`. The fetch is bound lazily so importing this stays cheap. */
export const jobs: JobHandlers = {
  ...savedSearchJobs,
  'catalog.image_sweep': async (_payload, signal) => void (await sweepOrphanImages({ signal })),
  // v0.20 search price fallback: off by default; a no-op while off or when the chosen source isn't usable
  'catalog.search_prices': async (_payload, signal) => {
    const { runSearchPrices } = await import('./searchPrice');
    await runSearchPrices(signal);
  },
  'catalog.image': async (payload, signal) => {
    const { politeImageFetch } = await import('./deps');
    return imageJob(politeImageFetch)(payload, signal);
  },
};
