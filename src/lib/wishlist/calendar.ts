import 'server-only';
import { query } from '@/lib/db';
import type { CalendarEntry, MemberItem, MyGrab, Occasion, OwnerItem } from '@/lib/types';
import { myGrabs } from './grabs';
import { ownerItems, visibleMemberItems } from './items';
import { listOccasions } from './occasions';
import { getDealStatsBatch } from './seams';

/** Days before an occasion a reserved gift should be bought by (shipping margin). */
export const BUY_BY_DAYS = 7;
/** Longest range one calendar request may cover. */
export const MAX_RANGE_DAYS = 400;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** `YYYY-MM-DD` shifted by `n` days (UTC calendar math, no timezone drift). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Month index (0-11) named by catalog's `seasonal` note ("Usually cheapest in November …"), else null. */
export function seasonalMonth(note: string): number | null {
  const m = /cheapest in (\p{L}+)/iu.exec(note);
  const i = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  return i >= 0 ? i : null;
}

export type CalendarInput = {
  /** The viewer's own items (A1: never anything grab- or group-derived from these). */
  own: OwnerItem[];
  occasions: Occasion[];
  /** Other people's items the viewer can see (view matrix). */
  member: MemberItem[];
  grabs: MyGrab[];
  /** productId → catalog `seasonal` note. */
  seasonal: Map<string, string>;
  /** Target-price hits from the viewer's price_drop notifications. */
  priceHits: { date: string; productId: string; title: string; cents: number }[];
};

/** True when a member's item can no longer be taken: solo reserved/bought, or a group gift funded/bought. */
export function isTaken(i: MemberItem): boolean {
  return i.mode === 'solo' ? i.claim === 'reserved' || i.claim === 'bought' : i.funded !== 'open';
}

/**
 * Builds the gifts calendar for `[from, to]` (inclusive `YYYY-MM-DD`). Pure: the loader gathers the inputs.
 * Own items carry nothing about grabs or groups (A1): `mine: true`, `groupIds: []`, no owner.
 * @returns Entries sorted by date, then kind, then title.
 */
export function buildCalendar(input: CalendarInput, from: string, to: string): CalendarEntry[] {
  const out: CalendarEntry[] = [];
  const add = (e: Omit<CalendarEntry, 'note' | 'occasion' | 'type' | 'priceCents' | 'groupIds' | 'owner' | 'itemId' | 'productId' | 'mine' | 'taken'> & Partial<CalendarEntry>) => {
    if (e.date < from || e.date > to) return;
    out.push({ itemId: null, productId: null, mine: false, owner: null, occasion: null, type: null, priceCents: null, groupIds: [], note: null, taken: false, ...e });
  };
  const occ = new Map(input.occasions.map((o) => [o.id, o]));
  const archived = new Map<string, CalendarEntry>();
  const archive = (key: string, e: Parameters<typeof add>[0]) => {
    const prev = archived.get(key);
    if (prev) prev.groupIds = [...new Set([...prev.groupIds, ...(e.groupIds ?? [])])].sort();
    else if (e.date >= from && e.date <= to) {
      add(e);
      archived.set(key, out[out.length - 1]!);
    }
  };

  for (const i of input.own) {
    if (i.status !== 'active') continue;
    const o = i.occasionId ? occ.get(i.occasionId) : undefined;
    if (!o) continue;
    const date = o.onDate.slice(0, 10);
    add({ date, kind: 'for_date', title: i.title, itemId: i.id, productId: i.productId, mine: true, occasion: o.name, type: i.type, priceCents: i.product?.cents ?? i.manualPrice?.cents ?? null });
    archive(`own:${o.id}`, { date: addDays(date, 1), kind: 'archive', title: o.name, mine: true, occasion: o.name, note: 'Items on this occasion move to Past.' });
  }
  const memberById = new Map(input.member.map((i) => [i.id, i]));
  for (const i of input.member) {
    if (i.status !== 'active' || !i.occasion) continue;
    const date = i.occasion.onDate.slice(0, 10);
    const base = { owner: i.owner, occasion: i.occasion.name, groupIds: i.groupIds };
    add({ ...base, date, kind: 'for_date', title: i.title, itemId: i.id, productId: i.productId, type: i.type, priceCents: i.product?.cents ?? i.manualPrice?.cents ?? null, taken: isTaken(i) });
    archive(`m:${i.owner.id}:${i.occasion.name}:${date}`, { ...base, date: addDays(date, 1), kind: 'archive', title: i.occasion.name, note: 'Items on this occasion move to Past.' });
  }
  for (const { grab, item } of input.grabs) {
    if (grab.state !== 'reserved' || item.status !== 'active' || !item.occasion) continue;
    add({
      date: addDays(item.occasion.onDate.slice(0, 10), -BUY_BY_DAYS),
      kind: 'buy_by',
      title: item.title,
      itemId: item.id,
      owner: item.owner,
      occasion: item.occasion.name,
      type: memberById.get(item.id)?.type ?? null,
      priceCents: item.product?.cents ?? item.manualPrice?.cents ?? null,
      groupIds: item.groupIds,
      note: `Buy by ${BUY_BY_DAYS} days before ${item.occasion.name}.`,
    });
  }
  const seen = new Set<string>();
  const firstYear = Number(from.slice(0, 4));
  const lastYear = Number(to.slice(0, 4));
  for (const i of [...input.own.map((x) => ({ x, mine: true })), ...input.member.map((x) => ({ x, mine: false }))]) {
    const pid = i.x.productId;
    const note = pid && i.x.status === 'active' ? input.seasonal.get(pid) : undefined;
    const month = note ? seasonalMonth(note) : null;
    if (month === null || seen.has(`${pid}:${i.mine}`)) continue;
    seen.add(`${pid}:${i.mine}`);
    const m = i.x as MemberItem;
    for (let y = firstYear; y <= lastYear; y++) {
      add({
        date: `${y}-${String(month + 1).padStart(2, '0')}-01`,
        kind: 'sale_season',
        title: i.x.title,
        itemId: i.x.id,
        productId: pid,
        mine: i.mine,
        owner: i.mine ? null : m.owner,
        type: i.x.type,
        priceCents: i.x.product?.cents ?? i.x.manualPrice?.cents ?? null,
        groupIds: i.mine ? [] : m.groupIds,
        taken: !i.mine && isTaken(m),
        note: note!,
      });
    }
  }
  for (const h of input.priceHits) add({ date: h.date, kind: 'price_hit', title: h.title, productId: h.productId, priceCents: h.cents, note: 'Hit your target price.' });

  const order = ['for_date', 'buy_by', 'archive', 'sale_season', 'price_hit'];
  return out.sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.kind) - order.indexOf(b.kind) || a.title.localeCompare(b.title));
}

/**
 * Gathers the viewer's calendar inputs and builds `[from, to]`. Own items come from `ownerItems` (A1: never reads
 * grabs); members' items, the viewer's own grabs and price-drop notifications are the viewer's to see.
 */
export async function loadCalendar(viewerId: string, from: string, to: string): Promise<CalendarEntry[]> {
  const [own, occasions, member, grabs] = [await ownerItems(viewerId), await listOccasions(viewerId), await visibleMemberItems(viewerId), await myGrabs(viewerId)];
  const pids = [...new Set([...own, ...member].map((i) => i.productId).filter((x): x is string => !!x))];
  const stats = await getDealStatsBatch(pids, viewerId);
  const seasonal = new Map([...stats].filter(([, d]) => d.seasonal).map(([id, d]) => [id, d.seasonal!]));
  const hits = await query<{ date: string; product_id: string; title: string; cents: number }>(
    `select (created_at at time zone 'UTC')::date::text as date, payload->>'productId' as product_id, payload->>'title' as title,
            (payload->>'cents')::int as cents
       from notifications
      where user_id = $1 and kind = 'price_drop' and payload->>'targetCents' is not null
        and (payload->>'cents')::int <= (payload->>'targetCents')::int
        and created_at >= $2::date and created_at < $3::date + 1
      order by created_at, id`,
    [viewerId, from, to],
  );
  return buildCalendar(
    { own, occasions, member, grabs, seasonal, priceHits: hits.map((h) => ({ date: h.date, productId: h.product_id, title: h.title, cents: h.cents })) },
    from,
    to,
  );
}
