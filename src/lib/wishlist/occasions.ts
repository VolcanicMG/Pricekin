import 'server-only';
import { query } from '@/lib/db';
import { nullable, obj, oneOf, opt, str } from '@/lib/http/validate';
import { PUSH_JOB } from '@/lib/notify/notify';
import type { Occasion } from '@/lib/types';
import { isoDate, notFound } from './common';

/** Recurring job kind (worker/registry.ts `RECURRING`, hourly). */
export const OCCASION_LIFECYCLE_JOB = 'wishlist.occasion_lifecycle';

export const createOccasionBody = obj({ name: str({ min: 1, max: 100 }), onDate: isoDate(), recurs: opt(nullable(oneOf(['yearly'] as const))) });
export const updateOccasionBody = obj({ name: opt(str({ min: 1, max: 100 })), onDate: opt(isoDate()), recurs: opt(nullable(oneOf(['yearly'] as const))) });

type Row = { id: string; name: string; on_date: string; recurs: 'yearly' | null; created_at: Date };
const COLS = 'id, name, on_date::text as on_date, recurs, created_at';
const toOccasion = (r: Row): Occasion => ({ id: r.id, name: r.name, onDate: r.on_date, recurs: r.recurs, createdAt: r.created_at.toISOString() });

/** The owner's occasions, soonest first. */
export async function listOccasions(ownerId: string): Promise<Occasion[]> {
  return (await query<Row>(`select ${COLS} from occasions where owner_id = $1 order by on_date, id`, [ownerId])).map(toOccasion);
}

/** One of the owner's occasions (404 otherwise, H9). */
export async function getOccasion(ownerId: string, id: string): Promise<Occasion> {
  const [r] = await query<Row>(`select ${COLS} from occasions where id = $1 and owner_id = $2`, [id, ownerId]);
  if (!r) throw notFound();
  return toOccasion(r);
}

export async function createOccasion(ownerId: string, b: { name: string; onDate: string; recurs?: 'yearly' | null }): Promise<Occasion> {
  const [r] = await query<Row>(
    `insert into occasions (owner_id, name, on_date, recurs) values ($1, $2, $3, $4) returning ${COLS}`,
    [ownerId, b.name, b.onDate, b.recurs ?? null],
  );
  return toOccasion(r!);
}

export async function updateOccasion(ownerId: string, id: string, b: { name?: string; onDate?: string; recurs?: 'yearly' | null }): Promise<Occasion> {
  const [r] = await query<Row>(
    `update occasions set name = coalesce($3, name), on_date = coalesce($4::date, on_date),
                          recurs = case when $5::boolean then $6 else recurs end
      where id = $1 and owner_id = $2 returning ${COLS}`,
    [id, ownerId, b.name ?? null, b.onDate ?? null, b.recurs !== undefined, b.recurs ?? null],
  );
  if (!r) throw notFound();
  return toOccasion(r);
}

/** Deletes an occasion; its items stay, without an occasion (FK `on delete set null`). */
export async function deleteOccasion(ownerId: string, id: string): Promise<void> {
  const rows = await query('delete from occasions where id = $1 and owner_id = $2 returning id', [id, ownerId]);
  if (!rows.length) throw notFound();
}

/**
 * A6: once `on_date + 1 day` begins in the owner's timezone, every active item on the occasion
 * moves to `past` identically, the owner gets one "re-list any of these?" notification, and yearly
 * occasions roll forward to their next date. One set-based statement that never reads `grabs`.
 * An unknown `users.tz` falls back to UTC.
 * @param now The clock (injected for tests).
 * @returns How many items moved to past.
 */
export async function runOccasionLifecycle(now: Date): Promise<number> {
  const [r] = await query<{ moved: number }>(
    `with due as (
       select o.id, o.owner_id, o.name, o.on_date, o.recurs,
              ($1::timestamptz at time zone coalesce(z.name, 'UTC'))::date as local_today
         from occasions o
         join users u on u.id = o.owner_id
         left join pg_timezone_names z on z.name = u.tz
        where o.on_date < ($1::timestamptz at time zone coalesce(z.name, 'UTC'))::date
          for update of o skip locked
     ),
     moved as (
       update items i set status = 'past', past_at = $1
         from due d where i.occasion_id = d.id and i.status = 'active'
       returning i.id, i.occasion_id
     ),
     notes as (
       insert into notifications (user_id, kind, payload)
       select d.owner_id, 'occasion_past',
              jsonb_build_object('occasionId', d.id, 'name', d.name, 'itemIds', jsonb_agg(m.id order by m.id))
         from moved m join due d on d.id = m.occasion_id
        group by d.id, d.owner_id, d.name
       returning id, user_id
     ),
     pushes as (
       insert into jobs (kind, payload)
       select $2, jsonb_build_object('id', n.id) from notes n
        where exists (select 1 from push_subscriptions p where p.user_id = n.user_id)
     ),
     rolled as (
       -- Next occurrence on or after local today (catches up if the worker was down for years).
       update occasions o
          set on_date = (d.on_date + make_interval(years => date_part('year', age(d.local_today - 1, d.on_date))::int + 1))::date
         from due d where o.id = d.id and d.recurs = 'yearly'
     )
     select count(*)::int as moved from moved`,
    [now, PUSH_JOB],
  );
  return r!.moved;
}
