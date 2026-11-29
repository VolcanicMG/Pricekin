import type { OnPriceChange } from '@/lib/types';

/** Called after a new price point that changed price or stock. */
export const notifyPriceChange: OnPriceChange = async (e) => {
  void e; // ponytail: no-op until wishlist's @/lib/alerts/onPriceChange lands; then delegate to it.
};
