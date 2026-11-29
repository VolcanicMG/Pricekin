import 'server-only';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { int, nullable, obj, oneOf, opt, str, type Infer } from '@/lib/http/validate';
import type { GrabState, ItemMode, ItemStatus, MyGrab, OwnGrab } from '@/lib/types';
import { isUniqueViolation, notFound } from './common';
import { toOwnGrab, VISIBLE_TO_VIEWER } from './items';

const CENTS = { min: 1, max: 1_000_000_000 };

/** POST /api/items/:id/grab. `targetCents` on an unclaimed item starts a group gift (v0.12); without it, a solo reservation. */
export const grabBody = obj({
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
  targetCents: opt(int(CENTS)),
});

/** PATCH /api/items/:id/grab. `targetCents` turns the caller's solo reservation into a group gift, or resets a group's goal. */
export const updateGrabBody = obj({
  state: opt(oneOf(['reserved', 'bought'] as const)),
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
  targetCents: opt(int(CENTS)),
});

const GRAB_COLS = 'id, state, amount_cents, note, created_at, updated_at';
type Row = { id: string; state: GrabState; amount_cents: number | null; note: string; created_at: Date; updated_at: Date };

/**
 * The item a grab transaction may act on: visible to the grabber (A4), not theirs, with an allowed
 * status. A3: grab transactions take only `FOR KEY SHARE` on the item, so owner edits never wait on them.
 */
async function lockItem(c: Db, userId: string, itemId: string, statuses: ItemStatus[]): Promise<void> {
  const [it] = await query(
    `select 1 from items i
      where i.id = $2 and i.owner_id <> $1 and i.status = any($3::text[]) and ${VISIBLE_TO_VIEWER}
      for key share of i`,
    [userId, itemId, statuses],
    c,
  );
  if (!it) throw notFound();
}

/**
 * The givers' claim on an item, row-locked so every grab-side write on one item runs one at a time.
 * Null = unclaimed; racing first givers then meet on the `gift_claims` primary key instead.
 */
async function lockClaim(c: Db, itemId: string): Promise<{ mode: ItemMode } | null> {
  const [claim] = await query<{ mode: ItemMode }>('select mode from gift_claims where item_id = $1 for update', [itemId], c);
  return claim ?? null;
}

/**
 * Grabs an item. Unclaimed: the caller picks the gift type, a solo reservation or (with `targetCents`) a
 * group gift they open as its first contributor. A claimed solo item is taken (409). A group gift takes one
 * contribution per user and closes once a contributor marked it bought (A5).
 */
export async function grab(userId: string, itemId: string, b: Infer<typeof grabBody>): Promise<OwnGrab> {
  try {
    return await tx(async (c) => {
      await lockItem(c, userId, itemId, ['active']);
      const claim = await lockClaim(c, itemId);
      const mode: ItemMode = claim?.mode ?? (b.targetCents !== undefined ? 'group' : 'solo');
      if (claim && (claim.mode === 'solo' || b.targetCents !== undefined)) throw new HttpError('conflict', 409, 'already grabbed');
      if (mode === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group gifts only');
      if (claim) {
        const [bought] = await query(`select 1 from grabs where item_id = $1 and state = 'bought' limit 1`, [itemId], c);
        if (bought) throw new HttpError('conflict', 409, 'already bought');
      } else {
        await query('insert into gift_claims (item_id, mode, target_cents) values ($1, $2, $3)', [itemId, mode, b.targetCents ?? null], c);
      }
      // A3 (v0.6): re-check status + visibility in the insert itself; an owner may have just removed/unshared it.
      const [row] = await query<Row>(
        `insert into grabs (item_id, mode, user_id, note, amount_cents)
         select i.id, $5, $1, $3, $4 from items i
          where i.id = $2 and i.owner_id <> $1 and i.status = 'active' and ${VISIBLE_TO_VIEWER}
         returning ${GRAB_COLS}`,
        [userId, itemId, b.note ?? '', b.amountCents ?? null, mode],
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
 * Updates the caller's grab. `targetCents` makes their claim a group gift (solo→group keeps their note,
 * state and row; only they can, since a solo item has one grab). `state: 'bought'` on a group gift marks
 * every contribution bought (A5); any other state change touches only the caller's own row.
 */
export async function updateGrab(userId: string, itemId: string, b: Infer<typeof updateGrabBody>): Promise<OwnGrab> {
  return tx(async (c) => {
    await lockItem(c, userId, itemId, ['active', 'past']);
    const claim = await lockClaim(c, itemId);
    const [cur] = await query<{ state: GrabState }>('select state from grabs where item_id = $1 and user_id = $2', [itemId, userId], c);
    if (!claim || !cur) throw notFound();
    let mode = claim.mode;
    if (b.targetCents !== undefined) {
      if (mode === 'solo' && cur.state === 'bought') throw new HttpError('conflict', 409, 'already bought');
      // The FK cascades the new mode onto the grab row.
      await query(`update gift_claims set mode = 'group', target_cents = $2 where item_id = $1`, [itemId, b.targetCents], c);
      mode = 'group';
    }
    if (mode === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group gifts only');
    const [mine] = await query<Row>(
      `update grabs set note = coalesce($3, note),
                        amount_cents = case when $4::boolean then $5::int else amount_cents end,
                        state = coalesce($6, state),
                        updated_at = now()
        where item_id = $1 and user_id = $2 returning ${GRAB_COLS}`,
      [itemId, userId, b.note ?? null, b.amountCents !== undefined, b.amountCents ?? null, b.state ?? null],
      c,
    );
    // A5: only 'bought' propagates; one contributor un-marking can't reset everyone else.
    if (mode === 'group' && b.state === 'bought') {
      await query(`update grabs set state = 'bought', updated_at = now() where item_id = $1 and state <> 'bought'`, [itemId], c);
    }
    return toOwnGrab(mine!);
  });
}

/**
 * Drops the caller's grab. Works even if the item is no longer shared with them (it's their own row).
 * The last grab out releases the claim, so the item is available again for either gift type.
 */
export async function ungrab(userId: string, itemId: string): Promise<void> {
  await tx(async (c) => {
    await lockClaim(c, itemId);
    const rows = await query('delete from grabs where item_id = $1 and user_id = $2 returning id', [itemId, userId], c);
    if (!rows.length) throw notFound();
    await query('delete from gift_claims where item_id = $1 and not exists (select 1 from grabs where item_id = $1)', [itemId], c);
  });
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
            i.id as item_id, i.title, i.url, i.owner_id, ou.display_name as owner_name, g.mode, i.status,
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
