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
