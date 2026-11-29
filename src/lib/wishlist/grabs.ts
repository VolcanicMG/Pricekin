import 'server-only';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { int, nullable, obj, oneOf, opt, str, type Infer } from '@/lib/http/validate';
import type { GrabState, ItemMode, ItemStatus, MyGrab, OwnGrab } from '@/lib/types';
import { isUniqueViolation, notFound } from './common';
import { toOwnGrab, VISIBLE_TO_VIEWER } from './items';

export const grabBody = obj({
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
});

export const updateGrabBody = obj({
  state: opt(oneOf(['reserved', 'bought'] as const)),
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
});

const GRAB_COLS = 'id, state, amount_cents, note, created_at, updated_at';
type Row = { id: string; state: GrabState; amount_cents: number | null; note: string; created_at: Date; updated_at: Date };

/**
 * The item a grab transaction may act on: visible to the grabber (A4), not theirs, with an allowed
 * status. A3: grab transactions take only `FOR KEY SHARE` on the item, so owner edits never wait on them.
 */
async function lockItem(c: Db, userId: string, itemId: string, statuses: ItemStatus[]) {
  const [it] = await query<{ mode: ItemMode }>(
    `select i.mode from items i
      where i.id = $2 and i.owner_id <> $1 and i.status = any($3::text[]) and ${VISIBLE_TO_VIEWER}
      for key share of i`,
    [userId, itemId, statuses],
    c,
  );
  if (!it) throw notFound();
  return it;
}

/**
 * Grabs an item. Solo: one grab per item, enforced by `grabs_solo_one` inside the transaction, so a
 * lost race is a 409. Group: one contribution per user; closed once a contributor marked it bought (A5).
 */
export async function grab(userId: string, itemId: string, b: Infer<typeof grabBody>): Promise<OwnGrab> {
  try {
    return await tx(async (c) => {
      const it = await lockItem(c, userId, itemId, ['active']);
      if (it.mode === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group items only');
      if (it.mode === 'group') {
        const [bought] = await query(`select 1 from grabs where item_id = $1 and state = 'bought' limit 1`, [itemId], c);
        if (bought) throw new HttpError('conflict', 409, 'already bought');
      }
      // A3 (v0.6): re-check status + visibility in the insert itself; an owner may have just removed/unshared it.
      const [row] = await query<Row>(
        `insert into grabs (item_id, mode, user_id, note, amount_cents)
         select i.id, i.mode, $1, $3, $4 from items i
          where i.id = $2 and i.owner_id <> $1 and i.status = 'active' and ${VISIBLE_TO_VIEWER}
         returning ${GRAB_COLS}`,
        [userId, itemId, b.note ?? '', b.amountCents ?? null],
        c,
      );
      if (!row) throw notFound();
      return toOwnGrab(row);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError('conflict', 409, 'already grabbed');
    throw err;
  }
}

/**
 * Updates the caller's grab. `state: 'bought'` on a group item marks every contribution bought (A5);
 * any other state change touches only the caller's own row.
 */
export async function updateGrab(userId: string, itemId: string, b: Infer<typeof updateGrabBody>): Promise<OwnGrab> {
  return tx(async (c) => {
    const it = await lockItem(c, userId, itemId, ['active', 'past']);
    if (it.mode === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group items only');
    const [mine] = await query<Row>(
      `update grabs set note = coalesce($3, note),
                        amount_cents = case when $4::boolean then $5::int else amount_cents end,
                        state = coalesce($6, state),
                        updated_at = now()
        where item_id = $1 and user_id = $2 returning ${GRAB_COLS}`,
      [itemId, userId, b.note ?? null, b.amountCents !== undefined, b.amountCents ?? null, b.state ?? null],
      c,
    );
    if (!mine) throw notFound();
    // A5: only 'bought' propagates; one contributor un-marking can't reset everyone else.
    if (it.mode === 'group' && b.state === 'bought') {
      await query(`update grabs set state = 'bought', updated_at = now() where item_id = $1 and state <> 'bought'`, [itemId], c);
    }
    return toOwnGrab(mine);
  });
}

/** Drops the caller's grab. Works even if the item is no longer shared with them (it's their own row). */
export async function ungrab(userId: string, itemId: string): Promise<void> {
  const rows = await query('delete from grabs where item_id = $1 and user_id = $2 returning id', [itemId, userId]);
  if (!rows.length) throw notFound();
}

/** GET /api/grabs?mine: the caller's shopping list, for items still shared with them. */
export async function myGrabs(userId: string): Promise<MyGrab[]> {
  const rows = await query<
    Row & {
      item_id: string;
      title: string;
      url: string | null;
      owner_id: string;
      owner_name: string;
      mode: ItemMode;
      status: ItemStatus;
      occasion_id: string | null;
      occasion_name: string | null;
      on_date: string | null;
    }
  >(
    `select g.id, g.state, g.amount_cents, g.note, g.created_at, g.updated_at,
            i.id as item_id, i.title, i.url, i.owner_id, ou.display_name as owner_name, i.mode, i.status,
            o.id as occasion_id, o.name as occasion_name, o.on_date::text as on_date
       from grabs g
       join items i on i.id = g.item_id
       join users ou on ou.id = i.owner_id
       left join occasions o on o.id = i.occasion_id
      where g.user_id = $1 and ${VISIBLE_TO_VIEWER}
      order by g.created_at, g.id`,
    [userId],
  );
  return rows.map((r) => ({
    grab: toOwnGrab(r),
    item: {
      id: r.item_id,
      title: r.title,
      url: r.url,
      owner: { id: r.owner_id, displayName: r.owner_name },
      mode: r.mode,
      status: r.status,
      occasion: r.occasion_id ? { id: r.occasion_id, name: r.occasion_name!, onDate: r.on_date! } : null,
    },
  }));
}
