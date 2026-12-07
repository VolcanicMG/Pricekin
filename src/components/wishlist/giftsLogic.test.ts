import { describe, expect, it } from 'vitest';
import type { CalendarEntry, MemberItem, MyGrab, OwnerItem } from '@/lib/types';
import { committed, filterEntries, filterRows, monthGrid, rowStatus, sortRows, type GroupRow, type RowFilters } from './giftsLogic';

const T = '2026-11-01T00:00:00.000Z';
const base = { url: null, notes: '', productId: null, occasionId: null, status: 'active' as const, pastAt: null, typeSource: null, groupIds: ['g1'], manualPrice: null };
const ana = { id: 'u-ana', displayName: 'Ana' };
const bo = { id: 'u-bo', displayName: 'Bo' };
const m = (id: string, o: Record<string, unknown>): GroupRow =>
  ({ mine: false, item: { ...base, id, title: id, priority: 3, createdAt: T, type: null, product: null, owner: ana, occasion: null, mode: 'solo', targetCents: null, viewer: 'member', claim: 'none', ...o } as MemberItem });
const mine = (id: string, o: Partial<OwnerItem> = {}): GroupRow => ({ mine: true, ownerName: 'Me', item: { ...base, id, title: id, priority: 3, createdAt: T, type: null, product: null, trackNote: null, priceCheck: null, ...o } });
const p = (cents: number | null) => ({ imageId: null, cents, verdict: 'fair' as const });

const rows: GroupRow[] = [
  m('a', { product: p(5000), priority: 5, createdAt: '2026-11-03T00:00:00Z', occasion: { name: 'X', onDate: '2026-12-20' }, type: 'books' }),
  m('b', { product: p(2000), claim: 'reserved', owner: bo, occasion: { name: 'Y', onDate: '2026-12-01' } }),
  m('c', { mode: 'group', targetCents: 9000, funded: 'open', contributors: 2, product: p(9000), createdAt: '2026-11-05T00:00:00Z' }),
  m('d', { claim: 'bought', product: null, priority: 1 }),
  mine('e', { product: p(1000), type: 'books' }),
];
const none: RowFilters = { status: 'all', memberId: null, type: null, budget: { minCents: null, maxCents: null } };
const ids = (r: GroupRow[]) => r.map((x) => x.item.id);

describe('All items', () => {
  it('status: own rows are always "mine" (A1)', () => {
    expect(rows.map(rowStatus)).toEqual(['available', 'reserved', 'group_open', 'bought', 'mine']);
  });

  it('sorts', () => {
    expect(ids(sortRows(rows, 'price_asc'))).toEqual(['e', 'b', 'a', 'c', 'd']);
    expect(ids(sortRows(rows, 'price_desc'))).toEqual(['c', 'a', 'b', 'e', 'd']);
    expect(ids(sortRows(rows, 'due', new Map([['e', '2026-11-20']])))).toEqual(['e', 'b', 'a', 'c', 'd']);
    expect(ids(sortRows(rows, 'priority'))).toEqual(['a', 'b', 'c', 'e', 'd']);
    expect(ids(sortRows(rows, 'recent'))).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(ids(sortRows(rows, 'member'))).toEqual(['a', 'c', 'd', 'b', 'e']);
  });

  it('filters by status, member, type and budget', () => {
    expect(ids(filterRows(rows, { ...none, status: 'available' }))).toEqual(['a']);
    expect(ids(filterRows(rows, { ...none, status: 'reserved' }))).toEqual(['b', 'd']);
    expect(ids(filterRows(rows, { ...none, status: 'group_open' }))).toEqual(['c']);
    expect(ids(filterRows(rows, { ...none, memberId: 'u-bo' }))).toEqual(['b']);
    expect(ids(filterRows(rows, { ...none, memberId: 'me' }))).toEqual(['e']);
    expect(ids(filterRows(rows, { ...none, type: 'books' }))).toEqual(['a', 'e']);
    expect(ids(filterRows(rows, { ...none, type: 'none' }))).toEqual(['b', 'c', 'd']);
    // Unknown prices drop out once a bound is set.
    expect(ids(filterRows(rows, { ...none, budget: { minCents: 1500, maxCents: 6000 } }))).toEqual(['a', 'b']);
  });
});

describe('calendar helpers', () => {
  const e = (o: Partial<CalendarEntry>): CalendarEntry => ({ date: '2026-12-01', kind: 'for_date', title: 't', itemId: 'i', productId: null, mine: false, owner: null, occasion: null, type: null, priceCents: null, groupIds: [], note: null, taken: false, ...o });
  it('filters entries; own entries only under all groups', () => {
    const list = [e({ title: 'own', mine: true, priceCents: 100 }), e({ title: 'g1', groupIds: ['g1'], priceCents: 5000, type: 'toys' }), e({ title: 'arch', kind: 'archive', groupIds: ['g1'] })];
    const titles = (x: CalendarEntry[]) => x.map((y) => y.title);
    expect(titles(filterEntries(list, { groupId: 'g1', type: null, budget: { minCents: null, maxCents: null } }))).toEqual(['g1', 'arch']);
    expect(titles(filterEntries(list, { groupId: null, type: 'toys', budget: { minCents: null, maxCents: null } }))).toEqual(['g1', 'arch']);
    expect(titles(filterEntries(list, { groupId: null, type: null, budget: { minCents: null, maxCents: 1000 } }))).toEqual(['own', 'arch']);
  });

  it('month grid starts on Monday and covers six weeks', () => {
    const g = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2026-11-30');
    expect(g[1]).toBe('2026-12-01');
    expect(g[41]).toBe('2027-01-10');
  });

  it('committed: solo counts price, group counts the pledge', () => {
    const grab = (mode: 'solo' | 'group', amount: number | null, cents: number | null, groupIds = ['g1']): MyGrab => ({
      grab: { id: 'x', state: 'reserved', amountCents: amount, note: '', createdAt: T, updatedAt: T, wrapped: false, privateNote: '' },
      item: { id: 'i', title: 't', url: null, owner: ana, mode, status: 'active', occasion: null, groupIds, product: cents === null ? null : p(cents), manualPrice: null },
    });
    expect(committed([grab('solo', null, 3000), grab('group', 1500, 9000), grab('solo', null, null), grab('solo', null, 100, ['g2'])], 'g1')).toEqual({ cents: 4500, unknown: 1 });
  });

  it('v0.26: the owner\'s manual price stands in when nothing is tracked; a tracked price wins', () => {
    const mp = { cents: 2500, store: 'Craft fair', updatedAt: T };
    const g = (product: number | null): MyGrab => ({
      grab: { id: 'x', state: 'reserved', amountCents: null, note: '', createdAt: T, updatedAt: T, wrapped: false, privateNote: '' },
      item: { id: 'i', title: 't', url: null, owner: ana, mode: 'solo', status: 'active', occasion: null, groupIds: ['g1'], product: product === null ? null : p(product), manualPrice: mp },
    });
    expect(committed([g(null), g(1000)], 'g1')).toEqual({ cents: 3500, unknown: 0 });
    const budget = { minCents: 2000, maxCents: 3000 };
    const est = m('z', { manualPrice: mp });
    expect(filterRows([est], { status: 'all', memberId: null, type: null, budget }).length).toBe(1);
    expect(filterRows([m('y', {})], { status: 'all', memberId: null, type: null, budget }).length).toBe(0);
  });
});
