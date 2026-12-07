// Pure view logic for the Gifts hub (no React, no fetch): sort/filter for Groups' All items, calendar filters and grid.
import type { CalendarEntry, ItemType, MemberItem, MyGrab, OwnerItem } from '@/lib/types';

/** A row in Groups' All items list: someone else's item, or one of the viewer's own (A1: no claim status at all). */
export type GroupRow = { mine: false; item: MemberItem } | { mine: true; item: OwnerItem; ownerName: string };

export type RowStatus = 'mine' | 'available' | 'reserved' | 'bought' | 'group_open' | 'group_funded' | 'group_bought';
export type StatusFilter = 'all' | 'available' | 'reserved' | 'group_open';
export type SortKey = 'price_asc' | 'price_desc' | 'due' | 'priority' | 'recent' | 'member';
export type Budget = { minCents: number | null; maxCents: number | null };
export type RowFilters = { status: StatusFilter; memberId: string | null; type: ItemType | 'none' | null; budget: Budget };

export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'due', label: 'Due date' },
  { key: 'price_asc', label: 'Price: low to high' },
  { key: 'price_desc', label: 'Price: high to low' },
  { key: 'priority', label: 'Priority' },
  { key: 'recent', label: 'Recently added' },
  { key: 'member', label: 'Member' },
];

/** What the row's status column shows. Own items are always `mine`, whatever anyone grabbed (A1). */
export function rowStatus(r: GroupRow): RowStatus {
  if (r.mine) return 'mine';
  const i = r.item;
  if (i.mode === 'solo') return i.claim === 'none' ? 'available' : i.claim;
  return i.funded === 'bought' ? 'group_bought' : i.funded === 'funded' ? 'group_funded' : 'group_open';
}

const price = (r: GroupRow) => r.item.product?.cents ?? r.item.manualPrice?.cents ?? null;
const due = (r: GroupRow, ownDue: Map<string, string>) => (r.mine ? ownDue.get(r.item.id) : r.item.occasion?.onDate) ?? null;
const memberName = (r: GroupRow) => (r.mine ? r.ownerName : r.item.owner.displayName);
const memberId = (r: GroupRow) => (r.mine ? null : r.item.owner.id);

/** True when `cents` is known and inside the budget; with no bounds set, everything passes. */
export function inBudget(cents: number | null, b: Budget): boolean {
  if (b.minCents === null && b.maxCents === null) return true;
  if (cents === null) return false;
  return (b.minCents === null || cents >= b.minCents) && (b.maxCents === null || cents <= b.maxCents);
}

/**
 * Applies All items filters. `memberId: 'me'` keeps the viewer's own rows. `type: 'none'` = untyped ("Other").
 * Status filters never match the viewer's own rows (they have no status, A1).
 */
export function filterRows(rows: GroupRow[], f: RowFilters): GroupRow[] {
  return rows.filter((r) => {
    if (f.status !== 'all') {
      const s = rowStatus(r);
      const ok = f.status === 'available' ? s === 'available' : f.status === 'reserved' ? s === 'reserved' || s === 'bought' : s === 'group_open' || s === 'group_funded';
      if (!ok) return false;
    }
    if (f.memberId !== null && (f.memberId === 'me' ? !r.mine : memberId(r) !== f.memberId)) return false;
    if (f.type !== null && (f.type === 'none' ? r.item.type !== null && r.item.type !== 'other' : r.item.type !== f.type)) return false;
    return inBudget(price(r), f.budget);
  });
}

/** Sorts All items; unknown prices/dates go last; ties fall back to title, then id (stable). */
export function sortRows(rows: GroupRow[], key: SortKey, ownDue: Map<string, string> = new Map()): GroupRow[] {
  const last = <T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : cmp(a, b));
  const num = (x: number, y: number) => x - y;
  const by: Record<SortKey, (a: GroupRow, b: GroupRow) => number> = {
    price_asc: (a, b) => last(price(a), price(b), num),
    price_desc: (a, b) => last(price(a), price(b), (x, y) => y - x),
    due: (a, b) => last(due(a, ownDue), due(b, ownDue), (x, y) => x.localeCompare(y)),
    priority: (a, b) => b.item.priority - a.item.priority,
    recent: (a, b) => b.item.createdAt.localeCompare(a.item.createdAt),
    member: (a, b) => memberName(a).localeCompare(memberName(b)),
  };
  return [...rows].sort((a, b) => by[key](a, b) || a.item.title.localeCompare(b.item.title) || a.item.id.localeCompare(b.item.id));
}

export type CalendarFilters = { type: ItemType | 'none' | null; budget: Budget; groupId: string | null };

/**
 * Calendar filters. A group filter keeps only entries shared through that group (own items carry no groups, A1,
 * so they show only under "All groups"). Entries without an item (archive dates) ignore type and budget.
 */
export function filterEntries(entries: CalendarEntry[], f: CalendarFilters): CalendarEntry[] {
  return entries.filter((e) => {
    if (f.groupId !== null && !e.groupIds.includes(f.groupId)) return false;
    if (e.kind === 'archive') return true;
    if (f.type !== null && (f.type === 'none' ? e.type !== null && e.type !== 'other' : e.type !== f.type)) return false;
    return inBudget(e.priceCents, f.budget);
  });
}

/** `YYYY-MM-DD` for a local date. */
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The Monday-first 6-week grid covering `month` (0-11) of `year`.
 * @returns 42 `YYYY-MM-DD` days; `from`/`to` are the first and last.
 */
export function monthGrid(year: number, month: number): string[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => ymd(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
}

/**
 * What the viewer has committed in one group: a solo reservation counts the item's price (when known),
 * a contribution counts the pledged amount. An item shared to several of the viewer's groups counts in each.
 */
export function committed(grabs: MyGrab[], groupId: string): { cents: number; unknown: number } {
  let cents = 0;
  let unknown = 0;
  for (const { grab, item } of grabs) {
    if (item.status === 'removed' || !item.groupIds.includes(groupId)) continue;
    const c = item.mode === 'group' ? grab.amountCents : (item.product?.cents ?? item.manualPrice?.cents ?? null);
    if (c === null) unknown++;
    else cents += c;
  }
  return { cents, unknown };
}
