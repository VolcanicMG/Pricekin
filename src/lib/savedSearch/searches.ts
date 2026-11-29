import 'server-only';
import type { DeleteSavedSearchesForUser } from '@/lib/types';

/** Account deletion hook (C10-1): drops the user's saved searches on the caller's client. Hits cascade; watches' `source_search_id` is set null. */
export const deleteSavedSearchesForUser: DeleteSavedSearchesForUser = async (userId, db) => {
  await db.query('delete from saved_searches where user_id = $1', [userId]);
};
