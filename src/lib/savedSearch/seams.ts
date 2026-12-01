import { discoverProducts } from '@/lib/ai/discover';
import { checkProductUrl, storePageImage } from '@/lib/ingest/checkUrl';
import { notify } from '@/lib/notify/notify';
import { upsertWatch } from '@/lib/wishlist/watches';
import type { DiscoverProducts, Notify, UpsertWatch } from '@/lib/types';

/** Cross-domain seams on one mutable object so tests can `vi.spyOn(seams, 'notify')`. Real modules since integration. */
export const seams: {
  discoverProducts: DiscoverProducts; upsertWatch: UpsertWatch; notify: Notify;
  checkProductUrl: typeof checkProductUrl; storePageImage: typeof storePageImage;
} = {
  discoverProducts,
  upsertWatch,
  notify,
  checkProductUrl,
  storePageImage,
};
