import 'server-only';
import { query, type Db } from '@/lib/db';

/**
 * Account deletion (v0.29): the user's wishlist-side data that item removal and leaving groups don't cover, in the
 * caller's transaction. Runs after `removeAllItemsForUser` and `leaveAllGroups`. Grabs stay for fellow contributors
 * (A3) but lose both notes. Never reads grabs on an owner path (A1).
 */
export async function eraseWishlistData(userId: string, email: string, db: Db): Promise<void> {
  // asks they made, and the grabbers' notifications about them
  const asks = await query<{ id: string }>('delete from reveal_requests where asker_id = $1 returning id', [userId], db);
  if (asks.length) await query("delete from notifications where kind = 'reveal_requested' and payload->>'requestId' = any($1::text[])", [asks.map((a) => a.id)], db);
  // a name they revealed reads like every other trace of them
  await query("update reveal_requests set display_name_snapshot = 'Former member' where grabber_id = $1 and display_name_snapshot is not null", [userId], db);
  // asks still waiting on them close as unanswered, so the asker isn't stuck and can ask again
  await query("update reveal_requests set answer = 'declined', answered_at = now() where grabber_id = $1 and answer is null", [userId], db);
  await query("update grabs set private_note = '', note = '' where user_id = $1 and (private_note <> '' or note <> '')", [userId], db);
  // invitations a group admin typed with their email while they had no active account
  await query('delete from group_invitations where email = $1 and user_id is null', [email], db);
  await query('delete from watches where user_id = $1', [userId], db);
  await query('delete from occasions where owner_id = $1', [userId], db);
  await query('delete from notifications where user_id = $1', [userId], db);
}
