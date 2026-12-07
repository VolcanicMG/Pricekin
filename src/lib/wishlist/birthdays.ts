import 'server-only';
import { query } from '@/lib/db';
import type { BirthdayEntry } from '@/lib/types';

/**
 * v0.30 `GET /api/birthdays`: the caller's own birthday (always) and those of active fellow members of a group they
 * share who chose to show it (`birthday_shared`). Same membership test as the group view; nothing else sees them.
 */
export async function birthdaysFor(viewerId: string): Promise<BirthdayEntry[]> {
  const rows = await query<{ id: string; display_name: string; birthday: string; group_id: string | null }>(
    `select u.id, u.display_name, u.birthday,
            (select min(a.group_id::text) from group_members a join group_members b on b.group_id = a.group_id
              where a.user_id = $1 and b.user_id = u.id and u.id <> $1) as group_id
       from users u
      where u.birthday is not null and u.status = 'active'
        and (u.id = $1 or (u.birthday_shared and exists (
              select 1 from group_members a join group_members b on b.group_id = a.group_id where a.user_id = $1 and b.user_id = u.id)))
      order by u.birthday, u.display_name, u.id`,
    [viewerId],
  );
  return rows.map((r) => ({ userId: r.id, displayName: r.display_name, birthday: r.birthday, mine: r.id === viewerId, groupId: r.group_id }));
}
