import 'server-only';
import { query, tx } from '@/lib/db';
import { notifyMany } from '@/lib/notify/notify';
import type { MemberItem } from '@/lib/types';
import { visibleMemberItems } from './items';

/** Days before an occasion that reminders go out (room to order and ship). */
export const REMINDER_WINDOWS = [5, 14] as const;

/** Still open to a giver, exactly as their own view shows it: nobody reserved it, or a group gift still collecting. */
const available = (i: MemberItem) => (i.mode === 'solo' ? i.claim === 'none' : i.funded === 'open');

type Due = { id: string; owner_id: string; owner_name: string; name: string; on_date: string; days: number; win: number };

/**
 * v0.31: "{occasion} is in N days", 14 and 5 days before (in the owner's timezone), once per occasion date and window.
 * Each window spans 5 days (10–14 and 1–5 days left); one that had already passed when the occasion was set is skipped,
 * never sent late, and nothing goes out on the day itself.
 * - Owner: a nudge to check their list. Built from the occasion alone; never reads grabs (A1, A7).
 * - Givers: active fellow members who can see items on it, with how many they can still get, counted from
 *   their own view (`visibleMemberItems`), so it tells them nothing new. Nothing left for them → no reminder.
 * @param now The clock (injected for tests).
 * @returns How many occasions were reminded.
 */
export async function runOccasionReminders(now: Date): Promise<number> {
  const due = await query<Due>(
    `select o.id, o.owner_id, u.display_name as owner_name, o.name, o.on_date::text as on_date, d.days, w.win
       from occasions o
       join users u on u.id = o.owner_id and u.status = 'active'
       left join pg_timezone_names z on z.name = u.tz
       cross join lateral (select o.on_date - ($1::timestamptz at time zone coalesce(z.name, 'UTC'))::date as days) d
       -- each window is its own 5 days (14: 10..14 days left, 5: 1..5), so two never land back to back
       cross join lateral (select min(x)::int as win from unnest($2::int[]) x where d.days <= x and d.days > x - 5) w
      where w.win is not null
        and not exists (select 1 from occasion_reminders r where r.occasion_id = o.id and r.on_date = o.on_date and r.window_days = w.win)
      order by o.on_date, o.id`,
    [now, REMINDER_WINDOWS],
  );
  let sent = 0;
  for (const o of due) {
    // ponytail: one visibleMemberItems read per giver; fine for family-sized groups, batch it if groups get large
    const givers = await query<{ user_id: string }>(
      `select distinct gm.user_id from items i
         join item_groups ig on ig.item_id = i.id
         join group_members gm on gm.group_id = ig.group_id
         join users u on u.id = gm.user_id and u.status = 'active'
        where i.occasion_id = $1 and i.status = 'active' and gm.user_id <> $2`,
      [o.id, o.owner_id],
    );
    const itemIds = new Set((await query<{ id: string }>(`select id from items where occasion_id = $1 and status = 'active'`, [o.id])).map((r) => r.id));
    const counts: [string, number][] = [];
    for (const g of givers) {
      const n = (await visibleMemberItems(g.user_id)).filter((i) => itemIds.has(i.id) && available(i)).length;
      if (n > 0) counts.push([g.user_id, n]);
    }
    const claimed = await tx(async (c) => {
      const [r] = await query(
        `insert into occasion_reminders (occasion_id, on_date, window_days) values ($1, $2, $3) on conflict do nothing returning occasion_id`,
        [o.id, o.on_date, o.win],
        c,
      );
      if (!r) return false; // another worker got here first
      await notifyMany(c, [o.owner_id], 'occasion_soon', { occasionId: o.id, name: o.name, onDate: o.on_date, days: o.days });
      for (const [userId, n] of counts) {
        await notifyMany(c, [userId], 'gift_reminder', { owner: { id: o.owner_id, displayName: o.owner_name }, name: o.name, onDate: o.on_date, days: o.days, available: n });
      }
      return true;
    });
    if (claimed) sent++;
  }
  await query(`delete from occasion_reminders where on_date < ($1::timestamptz)::date - 60`, [now]);
  return sent;
}
