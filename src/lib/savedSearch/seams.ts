import type { DiscoverProducts, Notify, UpsertWatch } from '@/lib/types';

/**
 * Cross-domain seams, held on one mutable object so tests can `vi.spyOn(seams, 'notify')`.
 * Defaults are inert until the real modules land.
 */
export const seams: { discoverProducts: DiscoverProducts; upsertWatch: UpsertWatch; notify: Notify } = {
  // ponytail: swap to `discoverProducts` from '@/lib/ai/discover' once platform lands it (null = AI off/cap hit).
  discoverProducts: async () => null,
  // ponytail: swap to `upsertWatch` from '@/lib/wishlist/watches' once wishlist lands it.
  upsertWatch: async () => {},
  // ponytail: swap to `notify` from '@/lib/notify/notify' once wishlist lands it.
  notify: async () => {},
};
