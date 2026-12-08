import 'server-only';
import { pool, query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { arr, int, nullable, obj, opt, str, url, type Infer } from '@/lib/http/validate';
import { enqueue, enqueueItemJob } from '@/lib/notify/notify';
import type { Contributor, FailReason, FundedState, GrabState, ItemMode, ItemProduct, ItemStatus, ItemType, ItemTypeSource, ListingStatus, MemberItem, NewGifts, OwnGrab, OwnerItem } from '@/lib/types';
import { notFound, uuid } from './common';
import { ITEM_UNSHARED_JOB } from './groups';
import { itemType, refreshItemType } from './itemType';
import { cleanUrl, getDealStatsBatch, getListingStatsBatch, isRedirectLink, MAX_TRACKED_PER_USER, REDIRECT_LINK_MESSAGE } from './seams';

/** Job: tell grabbers an item they grabbed was removed (A3). Payload `{ itemIds }`. */
export const ITEM_REMOVED_JOB = 'wishlist.item_removed';
/** Job: link an item's URL to a catalog product via `trackUrl`. Payload `{ itemId }`. */
export const TRACK_ITEM_JOB = 'wishlist.track_item';
/** Job (v0.32): tell fellow members a gift was shared to their group. Payload `{ itemId, groupIds }` (the new shares only). */
export const ITEM_ADDED_JOB = 'wishlist.item_added';

const MAX_GROUPS = 50;

/** v0.26 the owner's typed price estimate; `null` clears it. */
const manualPriceBody = opt(nullable(obj({ cents: int({ min: 0, max: 1_000_000_000 }), store: opt(nullable(str({ max: 100 }))) })));

/** POST /api/items body. No gift type or goal: those are the givers' choice (v0.12). */
export const createItemBody = obj({
  title: str({ min: 1, max: 300 }),
  url: opt(nullable(url())),
  notes: opt(str({ max: 2000 })),
  priority: opt(int({ min: 0, max: 5 })),
  occasionId: opt(nullable(uuid())),
  groupIds: opt(arr(uuid(), { max: MAX_GROUPS })),
  type: opt(nullable(itemType())),
  manualPrice: manualPriceBody,
});

/** PATCH /api/items/:id body. `groupIds` replaces the share set. `type: null` hands the type back to the guess layers. */
export const updateItemBody = obj({
  title: opt(str({ min: 1, max: 300 })),
  url: opt(nullable(url())),
  notes: opt(str({ max: 2000 })),
  priority: opt(int({ min: 0, max: 5 })),
  occasionId: opt(nullable(uuid())),
  groupIds: opt(arr(uuid(), { max: MAX_GROUPS })),
  type: opt(nullable(itemType())),
  manualPrice: manualPriceBody,
});

/** POST /api/items/:id/relist body (optional). Default occasion: kept if yearly, else none. */
export const relistBody = obj({ occasionId: opt(nullable(uuid())) });

type ItemRow = {
  id: string;
  title: string;
  url: string | null;
  notes: string;
  priority: number;
  product_id: string | null;
  occasion_id: string | null;
  status: ItemStatus;
  created_at: Date;
  past_at: Date | null;
  type: ItemType | null;
  type_source: ItemTypeSource | null;
  image_id: string | null;
  listing_id: string | null;
  group_ids: string[];
  price_cents: number | null;
  price_store: string | null;
  price_updated_at: Date | null;
};

// listing_id: the item's own listing (its product + its cleaned URL), the v0.18 A7 exception in `productsFor`
const ITEM_COLS = `i.id, i.title, i.url, i.notes, i.priority, i.product_id, i.occasion_id, i.status, i.created_at, i.past_at, i.type, i.type_source,
                   i.price_cents, i.price_store, i.price_updated_at,
                   (select p.image_id from products p where p.id = i.product_id) as image_id,
                   (select l.id from listings l where l.product_id = i.product_id and l.url = i.url limit 1) as listing_id`;

/**
 * Each item's price + verdict, keyed by item id (never reads grabs). v0.18 A7 exception: an item linked to its own
 * listing (`listing_id`) shows that listing's price and verdict only, to anyone who can see the item. An item with a
 * product but no own listing falls back to the product's stats as `viewerId` sees them (A7). Callers pass only rows
 * the viewer may see.
 * @returns item id → ItemProduct.
 */
export async function productsFor(rows: { id: string; product_id: string | null; image_id: string | null; listing_id: string | null }[], viewerId: string): Promise<Map<string, ItemProduct>> {
  const own = await getListingStatsBatch([...new Set(rows.flatMap((r) => (r.product_id && r.listing_id ? [r.listing_id] : [])))]);
  const byProduct = await getDealStatsBatch([...new Set(rows.flatMap((r) => (r.product_id && !r.listing_id ? [r.product_id] : [])))], viewerId);
  const out = new Map<string, ItemProduct>();
  for (const r of rows) {
    if (!r.product_id) continue;
    const d = r.listing_id ? own.get(r.listing_id) : byProduct.get(r.product_id);
    out.set(r.id, { imageId: r.image_id, cents: d?.current?.cents ?? null, verdict: d?.verdict ?? 'unknown' });
  }
  return out;
}

/** Item fields in a fixed key order (A1: owner JSON must be byte-stable). */
const fields = (r: ItemRow, products: Map<string, ItemProduct>) => ({
  id: r.id,
  title: r.title,
  url: r.url,
  notes: r.notes,
  priority: r.priority,
  productId: r.product_id,
  occasionId: r.occasion_id,
  status: r.status,
  createdAt: r.created_at.toISOString(),
  pastAt: r.past_at?.toISOString() ?? null,
  type: r.type,
  typeSource: r.type_source,
  product: products.get(r.id) ?? null,
  manualPrice: r.price_cents === null ? null : { cents: r.price_cents, store: r.price_store, updatedAt: r.price_updated_at!.toISOString() },
});

// ───────────── owner reads (A1: never touch grabs) ─────────────

// track_note (v0.18): an active item with a link but no product and no queued/running track job (a parked one doesn't
// count) is untracked; 'track_limit' while the owner is at the cap. Owner-only; reads jobs, never grabs.
const OWNER_SQL = `
  select ${ITEM_COLS},
         array(select ig.group_id::text from item_groups ig where ig.item_id = i.id order by 1) as group_ids,
         case when i.status = 'active' and i.url is not null and i.product_id is null
                   and not exists (select 1 from jobs j where j.kind = '${TRACK_ITEM_JOB}' and j.payload->>'itemId' = i.id::text and j.run_at < 'infinity')
              then case when (select count(*) from listing_trackers t where t.user_id = i.owner_id) >= ${MAX_TRACKED_PER_USER} then 'track_limit' else 'untracked' end
         end as track_note,
         -- v0.30 price_check: pending while the link waits for its track job or its own listing's first check
         case when i.status = 'active' and i.url is not null then
           case when i.product_id is null then
                  case when exists (select 1 from jobs j where j.kind = '${TRACK_ITEM_JOB}' and j.payload->>'itemId' = i.id::text and j.run_at < 'infinity') then 'pending' end
                when ol.last_checked_at is null and ol.status in ('ok', 'error') then 'pending'
                when ol.status is not null and not ol.priced then 'failed'
           end
         end as price_check,
         ol.status as check_status, ol.fail_reason as check_reason, ol.retailer as check_retailer
    from items i
    left join lateral (
      select l.status, l.fail_reason, l.retailer, l.last_checked_at, exists (select 1 from price_points pp where pp.listing_id = l.id) as priced
        from listings l where l.product_id = i.product_id and l.url = i.url limit 1) ol on true
   where i.owner_id = $1 and i.status <> 'removed'`;

type OwnerRow = ItemRow & {
  track_note: OwnerItem['trackNote']; price_check: 'pending' | 'failed' | null;
  check_status: ListingStatus | null; check_reason: FailReason | null; check_retailer: string | null;
};
/** v0.30 `priceCheck` from the owner row (exported for its unit test). */
export const priceCheckOf = (r: Pick<OwnerRow, 'price_check' | 'check_status' | 'check_reason' | 'check_retailer'>): OwnerItem['priceCheck'] =>
  r.price_check === 'pending' ? { state: 'pending' }
  : r.price_check === 'failed' ? { state: 'failed', status: r.check_status!, failReason: r.check_reason, retailer: r.check_retailer! }
  : null;
const toOwnerItem = (r: OwnerRow, products: Map<string, ItemProduct>): OwnerItem => ({ ...fields(r, products), groupIds: r.group_ids, trackNote: r.track_note, priceCheck: priceCheckOf(r) });

/**
 * The owner's own items (active + past), A1/A10: reads `items` and `item_groups` only — never
 * `grabs` — with an explicit `ORDER BY created_at, id`.
 */
export async function ownerItems(ownerId: string, db: Db = pool): Promise<OwnerItem[]> {
  const rows = await query<OwnerRow>(`${OWNER_SQL} order by i.created_at, i.id`, [ownerId], db);
  const products = await productsFor(rows, ownerId);
  return rows.map((r) => toOwnerItem(r, products));
}

/** One of the owner's items, or null if it isn't theirs / is removed. Never touches `grabs` (A1). */
export async function ownerItem(ownerId: string, itemId: string, db: Db = pool): Promise<OwnerItem | null> {
  const [r] = await query<OwnerRow>(`${OWNER_SQL} and i.id = $2`, [ownerId, itemId], db);
  return r ? toOwnerItem(r, await productsFor([r], ownerId)) : null;
}

// ───────────── member reads (view matrix) ─────────────

/** SQL: item `i` is shared to a group viewer `$1` is in (A4). */
export const VISIBLE_TO_VIEWER = `exists (select 1 from item_groups ig join group_members gm on gm.group_id = ig.group_id
                                  where ig.item_id = i.id and gm.user_id = $1)`;

/** `claim_mode` null = no giver has claimed it yet (v0.12). */
type MemberRow = ItemRow & { owner_id: string; owner_name: string; claim_mode: ItemMode | null; target_cents: number | null; occasion_name: string | null; on_date: string | null };
type GrabRow = {
  item_id: string;
  id: string;
  user_id: string;
  state: GrabState;
  amount_cents: number | null;
  note: string;
  created_at: Date;
  updated_at: Date;
  wrapped: boolean;
  private_note: string;
  display_name: string;
  named: boolean;
};

/** The viewer's own grab as a DTO. */
export const toOwnGrab = (g: Pick<GrabRow, 'id' | 'state' | 'amount_cents' | 'note' | 'created_at' | 'updated_at' | 'wrapped' | 'private_note'>): OwnGrab => ({
  id: g.id,
  state: g.state,
  amountCents: g.amount_cents,
  note: g.note,
  createdAt: g.created_at.toISOString(),
  updatedAt: g.updated_at.toISOString(),
  wrapped: g.wrapped,
  privateNote: g.private_note,
});

/** Builds the view-matrix shape for one item from all of its grabs. */
function toMemberItem(viewerId: string, r: MemberRow, grabs: GrabRow[], products: Map<string, ItemProduct>): MemberItem {
  const base = {
    ...fields(r, products),
    owner: { id: r.owner_id, displayName: r.owner_name },
    groupIds: r.group_ids,
    occasion: r.on_date ? { name: r.occasion_name!, onDate: r.on_date } : null,
  };
  const mine = grabs.find((g) => g.user_id === viewerId);
  if (r.claim_mode !== 'group') {
    if (mine) return { ...base, mode: 'solo', targetCents: null, viewer: 'grabber', claim: mine.state, myGrab: toOwnGrab(mine) };
    return { ...base, mode: 'solo', targetCents: null, viewer: 'member', claim: grabs[0]?.state ?? 'none' };
  }
  const total = grabs.reduce((s, g) => s + (g.amount_cents ?? 0), 0);
  const funded: FundedState = grabs.some((g) => g.state === 'bought')
    ? 'bought'
    : r.target_cents !== null && total >= r.target_cents
      ? 'funded'
      : 'open';
  if (!mine) return { ...base, mode: 'group', targetCents: r.target_cents, funded, viewer: 'member', contributors: grabs.length };
  const contributors = grabs.map(
    (g): Contributor => ({
      displayName: g.named ? g.display_name : null,
      state: g.state,
      amountCents: g.amount_cents,
      note: g.note,
      isMe: g.user_id === viewerId,
    }),
  );
  return { ...base, mode: 'group', targetCents: r.target_cents, funded, viewer: 'contributor', contributors, myGrab: toOwnGrab(mine) };
}

/**
 * Items visible to `viewerId` (A4) matching `where` (SQL over alias `i`, params from `$2`),
 * shaped per the view matrix. Never the viewer's own items (A1).
 */
async function memberItemsWhere(viewerId: string, where: string, params: unknown[], db: Db): Promise<MemberItem[]> {
  const rows = await query<MemberRow>(
    `select ${ITEM_COLS}, i.owner_id, ou.display_name as owner_name, gc.mode as claim_mode, gc.target_cents,
            o.name as occasion_name, o.on_date::text as on_date,
            array(select ig.group_id::text from item_groups ig join group_members gm on gm.group_id = ig.group_id and gm.user_id = $1
                   where ig.item_id = i.id order by 1) as group_ids
       from items i join users ou on ou.id = i.owner_id
       left join gift_claims gc on gc.item_id = i.id
       left join occasions o on o.id = i.occasion_id
      where i.owner_id <> $1 and ${VISIBLE_TO_VIEWER} and (${where})
      order by i.created_at, i.id`,
    [viewerId, ...params],
    db,
  );
  if (!rows.length) return [];
  // A contributor is named only to people who already share a group with them.
  const grabs = await query<GrabRow>(
    `select g.item_id, g.id, g.user_id, g.state, g.amount_cents, g.note, g.created_at, g.updated_at, g.wrapped, g.private_note, u.display_name,
            (g.user_id = $1 or exists (select 1 from group_members a join group_members b on b.group_id = a.group_id
                                        where a.user_id = $1 and b.user_id = g.user_id)) as named
       from grabs g join users u on u.id = g.user_id
      where g.item_id = any($2::uuid[])
      order by g.created_at, g.id`,
    [viewerId, rows.map((r) => r.id)],
    db,
  );
  const byItem = new Map<string, GrabRow[]>();
  for (const g of grabs) byItem.set(g.item_id, [...(byItem.get(g.item_id) ?? []), g]);
  const products = await productsFor(rows, viewerId);
  return rows.map((r) => toMemberItem(viewerId, r, byItem.get(r.id) ?? [], products));
}

/** Active items shared to a group, as member `viewerId` sees them. 404 unless they're in the group. */
export async function memberItems(viewerId: string, groupId: string): Promise<MemberItem[]> {
  const [m] = await query<{ seen_at: Date }>('select seen_at from group_members where group_id = $1 and user_id = $2', [groupId, viewerId]);
  if (!m) throw notFound();
  const items = await memberItemsWhere(
    viewerId,
    `i.status = 'active' and exists (select 1 from item_groups x where x.item_id = i.id and x.group_id = $2)`,
    [groupId],
    pool,
  );
  // v0.32: shared here after the viewer last opened this group (item_groups only; never grabs)
  const fresh = new Set((await query<{ item_id: string }>(
    'select item_id from item_groups where group_id = $1 and added_at > $2', [groupId, m.seen_at],
  )).map((r) => r.item_id));
  return items.map((i) => ({ ...i, isNew: fresh.has(i.id) }));
}

/**
 * v0.32 badge counts: active gifts by others shared to each of the viewer's groups after they last opened it.
 * `total` counts a gift once even when it's new in two groups. Reads item_groups/items only (never grabs).
 */
export async function newGifts(viewerId: string): Promise<NewGifts> {
  const rows = await query<{ group_id: string; item_id: string }>(
    `select x.group_id, x.item_id from item_groups x
       join group_members gm on gm.group_id = x.group_id and gm.user_id = $1
       join items i on i.id = x.item_id and i.status = 'active' and i.owner_id <> $1
      where x.added_at > gm.seen_at`,
    [viewerId],
  );
  const byGroup: Record<string, number> = {};
  for (const r of rows) byGroup[r.group_id] = (byGroup[r.group_id] ?? 0) + 1;
  return { total: new Set(rows.map((r) => r.item_id)).size, byGroup };
}

/** v0.32: the viewer opened this group; its gifts stop counting as new. 404 unless they're a member. */
export async function markGroupSeen(viewerId: string, groupId: string): Promise<void> {
  const rows = await query('update group_members set seen_at = now() where group_id = $1 and user_id = $2 returning 1', [groupId, viewerId]);
  if (!rows.length) throw notFound();
}

/** Every active item visible to `viewerId` across all their groups (view matrix; never their own, A1). */
export async function visibleMemberItems(viewerId: string): Promise<MemberItem[]> {
  return memberItemsWhere(viewerId, `i.status = 'active'`, [], pool);
}

/** One item (active or past) as a member sees it, or null if not visible to them. */
export async function memberItem(viewerId: string, itemId: string, db: Db = pool): Promise<MemberItem | null> {
  return (await memberItemsWhere(viewerId, `i.id = $2 and i.status in ('active', 'past')`, [itemId], db))[0] ?? null;
}

// ───────────── owner writes (A3: never read or lock grabs) ─────────────

/** 404 unless every group is one the owner belongs to. */
async function assertMyGroups(ownerId: string, groupIds: string[], db: Db): Promise<void> {
  if (!groupIds.length) return;
  const [r] = await query<{ n: number }>(
    'select count(*)::int as n from group_members where user_id = $1 and group_id = any($2::uuid[])',
    [ownerId, groupIds],
    db,
  );
  if (r!.n !== groupIds.length) throw notFound();
}

/** 404 unless the occasion is the owner's. */
async function assertMyOccasion(ownerId: string, occasionId: string | null | undefined, db: Db): Promise<void> {
  if (!occasionId) return;
  const [r] = await query('select 1 from occasions where id = $1 and owner_id = $2', [occasionId, ownerId], db);
  if (!r) throw notFound();
}

/** R1: http(s)-validated upstream, then stripped of affiliate/tracking params; shortener/redirector links are refused (400). */
function clean(u: string | null | undefined): { url: string | null | undefined; stripped: boolean } {
  if (u == null) return { url: u, stripped: false };
  const r = cleanUrl(u);
  if (isRedirectLink(r.url)) throw new HttpError('bad_request', 400, REDIRECT_LINK_MESSAGE);
  return r;
}

const withFlag = (item: OwnerItem, stripped: boolean): OwnerItem => (stripped ? { ...item, cleanedAffiliateTag: true } : item);

/**
 * Creates an item. Zero groups = private draft (A4). A URL is cleaned (R1) and linked to a product
 * by a worker job that calls `trackUrl`.
 */
export async function createItem(ownerId: string, input: Infer<typeof createItemBody>): Promise<OwnerItem> {
  const groupIds = [...new Set(input.groupIds ?? [])];
  const u = clean(input.url);
  const item = await tx(async (c) => {
    await assertMyOccasion(ownerId, input.occasionId, c);
    await assertMyGroups(ownerId, groupIds, c);
    const [row] = await query<{ id: string }>(
      `insert into items (owner_id, title, url, notes, priority, occasion_id, type, type_source, price_cents, price_store, price_updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, case when $7::text is null then null else 'owner' end, $8, $9, case when $8::int is null then null else now() end) returning id`,
      [ownerId, input.title, u.url ?? null, input.notes ?? '', input.priority ?? 0, input.occasionId ?? null, input.type ?? null, input.manualPrice?.cents ?? null, input.manualPrice?.store ?? null],
      c,
    );
    const id = row!.id;
    if (!input.type) {
      await refreshItemType(id, c);
    }
    if (groupIds.length) {
      await query('insert into item_groups (item_id, group_id) select $1, unnest($2::uuid[])', [id, groupIds], c);
      await enqueue(c, ITEM_ADDED_JOB, { itemId: id, groupIds });
    }
    if (u.url) await enqueue(c, TRACK_ITEM_JOB, { itemId: id });
    return (await ownerItem(ownerId, id, c))!;
  });
  return withFlag(item, u.stripped);
}

/**
 * Edits an active item. `groupIds` replaces the share set; dropped groups queue an `item_unshared`
 * job (A3). Past items are read-only (409; relist instead).
 */
export async function updateItem(ownerId: string, itemId: string, p: Infer<typeof updateItemBody>): Promise<OwnerItem> {
  const u = clean(p.url);
  const item = await tx(async (c) => {
    const [cur] = await query<{ status: ItemStatus; url: string | null; product_id: string | null }>(
      `select status, url, product_id from items where id = $1 and owner_id = $2 and status <> 'removed' for no key update`,
      [itemId, ownerId],
      c,
    );
    if (!cur) throw notFound();
    if (cur.status !== 'active') throw new HttpError('conflict', 409, 'past items are read-only; relist instead');
    await assertMyOccasion(ownerId, p.occasionId, c);

    const set: [string, unknown][] = [];
    if (p.title !== undefined) set.push(['title', p.title]);
    if (p.notes !== undefined) set.push(['notes', p.notes]);
    if (p.priority !== undefined) set.push(['priority', p.priority]);
    if (p.occasionId !== undefined) set.push(['occasion_id', p.occasionId]);
    const urlChanged = u.url !== undefined && u.url !== cur.url;
    if (urlChanged) set.push(['url', u.url], ['product_id', null]);
    if (p.type) set.push(['type', p.type], ['type_source', 'owner']);
    else if (p.type === null) set.push(['type', null], ['type_source', null]);
    if (p.manualPrice) set.push(['price_cents', p.manualPrice.cents], ['price_store', p.manualPrice.store ?? null], ['price_updated_at', new Date()]);
    else if (p.manualPrice === null) set.push(['price_cents', null], ['price_store', null], ['price_updated_at', null]);
    if (set.length) {
      await query(`update items set ${set.map(([col], i) => `${col} = $${i + 2}`).join(', ')} where id = $1`, [itemId, ...set.map(([, v]) => v)], c);
    }
    // A new title or link (or a cleared owner choice) re-runs the guess layers; an owner's type stays.
    if (p.type === null || p.title !== undefined || urlChanged) {
      await refreshItemType(itemId, c);
    }
    // re-sending the same unlinked URL retries the link (e.g. after the tracking limit, v0.18)
    if (u.url && (urlChanged || cur.product_id === null)) await enqueue(c, TRACK_ITEM_JOB, { itemId });

    if (p.groupIds) {
      const next = [...new Set(p.groupIds)];
      await assertMyGroups(ownerId, next, c);
      const dropped = await query('delete from item_groups where item_id = $1 and not (group_id = any($2::uuid[])) returning group_id', [itemId, next], c);
      const added = await query<{ group_id: string }>('insert into item_groups (item_id, group_id) select $1, unnest($2::uuid[]) on conflict do nothing returning group_id', [itemId, next], c);
      if (dropped.length) await enqueueItemJob(c, ITEM_UNSHARED_JOB, [itemId]);
      if (added.length) await enqueue(c, ITEM_ADDED_JOB, { itemId, groupIds: added.map((r) => r.group_id) });
    }
    return (await ownerItem(ownerId, itemId, c))!;
  });
  return withFlag(item, u.stripped);
}

/** Soft-deletes items (A3) and queues the grabber notification job in the same transaction. */
async function removeWhere(db: Db, where: string, params: unknown[]): Promise<void> {
  const rows = await query<{ id: string }>(`update items set status = 'removed' where status <> 'removed' and ${where} returning id`, params, db);
  await enqueueItemJob(db, ITEM_REMOVED_JOB, rows.map((r) => r.id));
}

/** DELETE /api/items/:id: soft delete; idempotent; identical regardless of grabs (A3). */
export async function removeItem(ownerId: string, itemId: string): Promise<void> {
  await tx(async (c) => {
    const [own] = await query('select 1 from items where id = $1 and owner_id = $2 for no key update', [itemId, ownerId], c);
    if (!own) throw notFound();
    await removeWhere(c, 'id = $1', [itemId]);
  });
}

/** Account deletion (v0.3): removes every item the user owns through the normal path, in the caller's tx. */
export async function removeAllItemsForUser(userId: string, db: Db): Promise<void> {
  await removeWhere(db, 'owner_id = $1', [userId]);
}

/**
 * Re-lists a past item (A6): a fresh row with no grabs, shared to the groups the owner is still in.
 * @param occasionId Override; default keeps a yearly occasion and drops a one-off one.
 */
export async function relistItem(ownerId: string, itemId: string, b: Infer<typeof relistBody>): Promise<OwnerItem> {
  return tx(async (c) => {
    const [cur] = await query<{ status: ItemStatus }>('select status from items where id = $1 and owner_id = $2 and status <> $3', [itemId, ownerId, 'removed'], c);
    if (!cur) throw notFound();
    if (cur.status !== 'past') throw new HttpError('conflict', 409, 'only past items can be re-listed');
    await assertMyOccasion(ownerId, b.occasionId, c);
    const [row] = await query<{ id: string }>(
      `insert into items (owner_id, product_id, title, url, notes, priority, type, type_source, price_cents, price_store, price_updated_at, occasion_id)
       select i.owner_id, i.product_id, i.title, i.url, i.notes, i.priority, i.type, i.type_source, i.price_cents, i.price_store, i.price_updated_at,
              case when $3::boolean then $4::uuid
                   else (select o.id from occasions o where o.id = i.occasion_id and o.recurs = 'yearly') end
         from items i where i.id = $1 and i.owner_id = $2
       returning id`,
      [itemId, ownerId, b.occasionId !== undefined, b.occasionId ?? null],
      c,
    );
    const shared = await query<{ group_id: string }>(
      `insert into item_groups (item_id, group_id)
       select $1, ig.group_id from item_groups ig join group_members gm on gm.group_id = ig.group_id and gm.user_id = $3
        where ig.item_id = $2
       returning group_id`,
      [row!.id, itemId, ownerId],
      c,
    );
    if (shared.length) await enqueue(c, ITEM_ADDED_JOB, { itemId: row!.id, groupIds: shared.map((r) => r.group_id) });
    return (await ownerItem(ownerId, row!.id, c))!;
  });
}
