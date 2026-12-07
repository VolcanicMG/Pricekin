import 'server-only';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { bool, int, nullable, obj, oneOf, opt, str, type Infer } from '@/lib/http/validate';
import type { GrabState, ItemMode, ItemStatus, MyGrab, OwnGrab } from '@/lib/types';
import { isUniqueViolation, notFound } from './common';
import { productsFor, toOwnGrab, VISIBLE_TO_VIEWER } from './items';

const CENTS = { min: 1, max: 1_000_000_000 };

/**
 * POST /api/items/:id/grab (v0.12). `intent` must match the item's claim: `solo` and `start_group` (with
 * `targetCents`) need an available item, `join_group` an open group gift. A mismatch is 409 `claim_changed`.
 */
export const grabBody = obj({
  intent: oneOf(['solo', 'start_group', 'join_group'] as const),
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
  targetCents: opt(int(CENTS)),
});

/**
 * PATCH /api/items/:id/grab. `targetCents` turns the caller's solo reservation into a group gift, or resets a group's goal.
 * `wrapped` and `privateNote` (v0.16 shopping checklist) are the caller's alone and never shown to anyone else.
 */
export const updateGrabBody = obj({
  state: opt(oneOf(['reserved', 'bought'] as const)),
  note: opt(str({ max: 2000 })),
  amountCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))),
  targetCents: opt(int(CENTS)),
  wrapped: opt(bool()),
  privateNote: opt(str({ max: 2000 })),
});

const GRAB_COLS = 'id, state, amount_cents, note, created_at, updated_at, wrapped, private_note';
type Row = { id: string; state: GrabState; amount_cents: number | null; note: string; created_at: Date; updated_at: Date; wrapped: boolean; private_note: string };

/**
 * The item a grab transaction may act on: visible to the grabber (A4), not theirs, with an allowed
 * status. A3: grab transactions take only `FOR KEY SHARE` on the item, so owner edits never wait on them.
 */
async function lockItem(c: Db, userId: string, itemId: string, statuses: ItemStatus[]): Promise<ItemStatus> {
  const [it] = await query<{ status: ItemStatus }>(
    `select i.status from items i
      where i.id = $2 and i.owner_id <> $1 and i.status = any($3::text[]) and ${VISIBLE_TO_VIEWER}
      for key share of i`,
    [userId, itemId, statuses],
    c,
  );
  if (!it) throw notFound();
  return it.status;
}

/**
 * The givers' claim on an item, row-locked so every grab-side write on one item runs one at a time.
 * Null = unclaimed; racing first givers then meet on the `gift_claims` primary key instead.
 */
async function lockClaim(c: Db, itemId: string): Promise<{ mode: ItemMode } | null> {
  const [claim] = await query<{ mode: ItemMode }>('select mode from gift_claims where item_id = $1 for update', [itemId], c);
  return claim ?? null;
}

const claimChanged = () => new HttpError('claim_changed', 409, 'Someone just changed this gift. Refresh to see it.');

/** 400 when the body's fields don't fit its `intent`. */
function checkIntent(b: Infer<typeof grabBody>): void {
  if (b.intent === 'start_group' && b.targetCents === undefined) throw new HttpError('bad_request', 400, 'targetCents: required to start a group gift');
  if (b.intent !== 'start_group' && b.targetCents !== undefined) throw new HttpError('bad_request', 400, 'targetCents: only with intent start_group');
  if (b.intent === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group gifts only');
}

/**
 * Grabs an item per `intent`: on an available item, a solo reservation (`solo`) or a group gift the caller
 * opens as its first contributor (`start_group`); on an open group gift, one contribution per user
 * (`join_group`), closed once a contributor marked it bought (A5). Never infers one intent from another.
 */
export async function grab(userId: string, itemId: string, b: Infer<typeof grabBody>): Promise<OwnGrab> {
  checkIntent(b);
  try {
    return await tx(async (c) => {
      await lockItem(c, userId, itemId, ['active']);
      const claim = await lockClaim(c, itemId);
      const mode: ItemMode = b.intent === 'solo' ? 'solo' : 'group';
      if (b.intent === 'join_group' ? claim?.mode !== 'group' : claim) throw claimChanged();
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
    // A racing first giver created the claim between our lock and insert.
    if (isUniqueViolation(err, 'gift_claims_pkey')) throw claimChanged();
    if (isUniqueViolation(err)) throw new HttpError('conflict', 409, 'already grabbed');
    throw err;
  }
}

/**
 * Updates the caller's grab. `targetCents` makes their claim a group gift (solo→group keeps their note,
 * state and row; only they can, since a solo item has one grab) or resets an open group's goal; 409 on a
 * past item or a bought gift. `state: 'bought'` on a group gift marks
 * every contribution bought (A5); any other state change touches only the caller's own row.
 */
export async function updateGrab(userId: string, itemId: string, b: Infer<typeof updateGrabBody>): Promise<OwnGrab> {
  return tx(async (c) => {
    const status = await lockItem(c, userId, itemId, ['active', 'past']);
    const claim = await lockClaim(c, itemId);
    const [cur] = await query<{ state: GrabState }>('select state from grabs where item_id = $1 and user_id = $2', [itemId, userId], c);
    if (!claim || !cur) throw notFound();
    let mode = claim.mode;
    if (b.targetCents !== undefined) {
      // A past item's gift is settled: no new group nobody could join.
      if (status !== 'active') throw new HttpError('conflict', 409, 'past items are read-only');
      if (mode === 'solo' && cur.state === 'bought') throw new HttpError('conflict', 409, 'already bought');
      if (mode === 'group') {
        const [bought] = await query(`select 1 from grabs where item_id = $1 and state = 'bought' limit 1`, [itemId], c);
        if (bought) throw new HttpError('conflict', 409, 'already bought');
      }
      // The FK cascades the new mode onto the grab row.
      await query(`update gift_claims set mode = 'group', target_cents = $2 where item_id = $1`, [itemId, b.targetCents], c);
      mode = 'group';
    }
    if (mode === 'solo' && b.amountCents != null) throw new HttpError('bad_request', 400, 'amountCents: group gifts only');
    const [mine] = await query<Row>(
      `update grabs set note = coalesce($3, note),
                        amount_cents = case when $4::boolean then $5::int else amount_cents end,
                        state = coalesce($6, state),
                        wrapped = coalesce($7, wrapped),
                        private_note = coalesce($8, private_note),
                        updated_at = now()
        where item_id = $1 and user_id = $2 returning ${GRAB_COLS}`,
      [itemId, userId, b.note ?? null, b.amountCents !== undefined, b.amountCents ?? null, b.state ?? null, b.wrapped ?? null, b.privateNote ?? null],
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
  // A1/A3: no grab → 404 before any lock, so the owner (or anyone) can't time a giver's claim lock.
  const [mine] = await query('select 1 from grabs where item_id = $1 and user_id = $2', [itemId, userId]);
  if (!mine) throw notFound();
  await tx(async (c) => {
    // Lock order claim → grab, same as updateGrab (deleting the grab first would deadlock against it).
    await lockClaim(c, itemId);
    const rows = await query('delete from grabs where item_id = $1 and user_id = $2 returning id', [itemId, userId], c);
    if (!rows.length) throw notFound(); // a concurrent ungrab got there first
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
      product_id: string | null;
      image_id: string | null;
      listing_id: string | null;
      group_ids: string[];
      price_cents: number | null;
      price_store: string | null;
      price_updated_at: Date | null;
    }
  >(
    `select g.id, g.state, g.amount_cents, g.note, g.created_at, g.updated_at, g.wrapped, g.private_note,
            i.id as item_id, i.title, i.url, i.owner_id, ou.display_name as owner_name, g.mode, i.status,
            o.id as occasion_id, o.name as occasion_name, o.on_date::text as on_date,
            i.product_id, i.price_cents, i.price_store, i.price_updated_at, (select p.image_id from products p where p.id = i.product_id) as image_id,
            (select l.id from listings l where l.product_id = i.product_id and l.url = i.url limit 1) as listing_id,
            array(select ig.group_id::text from item_groups ig join group_members gm on gm.group_id = ig.group_id and gm.user_id = $1
                   where ig.item_id = i.id order by 1) as group_ids
       from grabs g
       join items i on i.id = g.item_id
       join users ou on ou.id = i.owner_id
       left join occasions o on o.id = i.occasion_id
      where g.user_id = $1 and ${VISIBLE_TO_VIEWER}
      order by g.created_at, g.id`,
    [userId],
  );
  const products = await productsFor(rows.map((r) => ({ ...r, id: r.item_id })), userId);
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
      groupIds: r.group_ids,
      product: products.get(r.item_id) ?? null,
      manualPrice: r.price_cents === null ? null : { cents: r.price_cents, store: r.price_store, updatedAt: r.price_updated_at!.toISOString() },
    },
  }));
}
