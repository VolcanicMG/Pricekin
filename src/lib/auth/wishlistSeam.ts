import { HttpError } from '@/lib/http/errors';
import type { JoinGroup, LeaveAllGroups, RemoveAllItemsForUser } from '@/lib/types';

// TODO(v0.5 merge): replace with `import { joinGroup, leaveAllGroups } from '@/lib/wishlist/groups'`
// and `import { removeAllItemsForUser } from '@/lib/wishlist/items'` once wishlist lands, then delete this file.

/** Shim: fails closed (no join) until wishlist's `joinGroup` exists. */
export const joinGroup: JoinGroup = async () => {
  throw new HttpError('invalid_invite');
};

/** Shim: no-op until wishlist's `leaveAllGroups` exists. */
export const leaveAllGroups: LeaveAllGroups = async () => {};

/** Shim: no-op until wishlist's `removeAllItemsForUser` exists. */
export const removeAllItemsForUser: RemoveAllItemsForUser = async () => {};
