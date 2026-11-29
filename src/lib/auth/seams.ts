import { HttpError } from '@/lib/http/errors';
import type { DeleteSavedSearchesForUser, JoinGroup, LeaveAllGroups, RemoveAllItemsForUser } from '@/lib/types';

// Typed shims for other domains' seams until their branches merge; then swap each for the real import:
// TODO(v0.5 merge): `joinGroup`, `leaveAllGroups` from '@/lib/wishlist/groups'; `removeAllItemsForUser` from '@/lib/wishlist/items'.
// TODO(catalog merge): `deleteSavedSearchesForUser` from '@/lib/savedSearch/searches'.

/** Shim: fails closed (no join) until wishlist's `joinGroup` exists. */
export const joinGroup: JoinGroup = async () => {
  throw new HttpError('invalid_invite');
};

/** Shim: no-op until wishlist's `leaveAllGroups` exists. */
export const leaveAllGroups: LeaveAllGroups = async () => {};

/** Shim: no-op until wishlist's `removeAllItemsForUser` exists. */
export const removeAllItemsForUser: RemoveAllItemsForUser = async () => {};

/** Shim: no-op until catalog's `deleteSavedSearchesForUser` exists (C10-1). */
export const deleteSavedSearchesForUser: DeleteSavedSearchesForUser = async () => {};

// TODO(catalog merge): `import { CATEGORIES } from '@/lib/search/categories'` (this mirrors catalog's branch list).
/** Shim of catalog's `ParsedQuery.category` enum for the AI output validator. */
export const CATEGORIES = [
  'tv', 'laptops', 'phones', 'headphones', 'audio', 'cameras', 'gaming', 'storage', 'computers',
  'appliances', 'kitchen', 'home', 'furniture', 'tools', 'toys', 'books', 'clothing', 'shoes',
  'sports', 'outdoors', 'beauty', 'health', 'grocery', 'pets', 'automotive', 'office',
] as const;
