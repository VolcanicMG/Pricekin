import { query } from '@/lib/db';
import { downloadImage, ImageRejected, storeImage, type ImageFetch } from '@/lib/images/store';
import { sweepOrphanImages } from '@/lib/images/sweep';
import type { JobHandler, JobHandlers } from '@/lib/types';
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
  'catalog.image_sweep': async (_payload, signal) => {
    await (await import('./preview')).sweepPreviews();
    await (await import('./findStores')).sweepStoreSearches();
    await sweepOrphanImages({ signal });
  },
  // v0.30: one fresh read of a pasted link for the item form (readPreview serves the result)
  'catalog.preview': async (payload, signal) => {
    const id = (payload as { previewId?: unknown } | null)?.previewId;
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('catalog.preview: bad payload');
    const [{ runPreview }, { ingestDeps, politeImageFetch }] = await Promise.all([import('./preview'), import('./deps')]);
    await runPreview(id, signal, { extract: ingestDeps.extract, imageFetch: politeImageFetch });
  },
  // v0.31: one AI "Find other stores" lookup (Claude web search, then Pricekin reads and matches each link)
  'catalog.ai_find_stores': async (payload, signal) => {
    const id = (payload as { searchId?: unknown } | null)?.searchId;
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('catalog.ai_find_stores: bad payload');
    const [{ runStoreSearch }, { ingestDeps }, { callClaude }] = await Promise.all([import('./findStores'), import('./deps'), import('@/lib/ai/claude')]);
    await runStoreSearch(id, signal, { claude: callClaude, extract: ingestDeps.extract });
  },
  'catalog.image': async (payload, signal) => {
    const { politeImageFetch } = await import('./deps');
    return imageJob(politeImageFetch)(payload, signal);
  },
};
