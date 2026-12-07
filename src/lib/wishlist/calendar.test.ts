import { afterAll, describe, expect, it } from 'vitest';
import * as calendarRoute from '@/app/api/gifts/calendar/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as occasionsRoute from '@/app/api/occasions/route';
import { pool } from '@/lib/db';
import type { MemberItem, MyGrab, OwnerItem } from '@/lib/types';
import { addDays, buildCalendar, isTaken, seasonalMonth, type CalendarInput } from './calendar';
import { joinGroup } from './groups';
import { call, user } from './testkit';

afterAll(() => pool.end());

const T = '2026-11-01T00:00:00.000Z';
const fieldsOf = { url: null, notes: '', priority: 3, status: 'active' as const, createdAt: T, pastAt: null, typeSource: null, manualPrice: null };
const own = (o: Partial<OwnerItem>): OwnerItem => ({ ...fieldsOf, id: 'i1', title: 'Headphones', productId: 'p1', occasionId: 'o1', type: 'headphones', product: { imageId: null, cents: 19900, verdict: 'fair' }, groupIds: ['g1'], trackNote: null, priceCheck: null, ...o });
const ana = { id: 'u-ana', displayName: 'Ana' };
const member = (o: Partial<MemberItem>): MemberItem =>
  ({ ...fieldsOf, id: 'm1', title: 'Pan', productId: null, occasionId: 'ox', type: 'kitchen', product: null, owner: ana, groupIds: ['g1'], occasion: { name: 'Ana bday', onDate: '2026-12-10' }, mode: 'solo', targetCents: null, viewer: 'member', claim: 'reserved', ...o }) as MemberItem;
const input = (o: Partial<CalendarInput> = {}): CalendarInput => ({
  own: [own({})],
  occasions: [{ id: 'o1', name: 'Christmas', onDate: '2026-12-25', recurs: 'yearly', createdAt: T }],
  member: [member({})],
  grabs: [],
  seasonal: new Map(),
  priceHits: [],
  ...o,
});

describe('buildCalendar', () => {
  it('own items: for date + archive date, with no group or grab data (A1)', () => {
    const out = buildCalendar(input({ member: [] }), '2026-12-01', '2026-12-31');
    expect(out.map((e) => [e.date, e.kind, e.title])).toEqual([
      ['2026-12-25', 'for_date', 'Headphones'],
      ['2026-12-26', 'archive', 'Christmas'],
    ]);
    for (const e of out) expect(e).toMatchObject({ mine: true, owner: null, groupIds: [] });
    expect(out[0]).toMatchObject({ priceCents: 19900, type: 'headphones', occasion: 'Christmas' });
  });

  it('members’ items, one archive per occasion, buy-by only for reserved grabs', () => {
    const grab = (state: 'reserved' | 'bought', id: string): MyGrab => ({
      grab: { id: `g-${id}`, state, amountCents: null, note: '', createdAt: T, updatedAt: T, wrapped: false, privateNote: '' },
      item: { id, title: 'Pan', url: null, owner: ana, mode: 'solo', status: 'active', occasion: { id: 'ox', name: 'Ana bday', onDate: '2026-12-10' }, groupIds: ['g1'], product: null, manualPrice: null },
    });
    const out = buildCalendar(
      input({ own: [], member: [member({}), member({ id: 'm2', title: 'Mug' })], grabs: [grab('reserved', 'm1'), grab('bought', 'm2')] }),
      '2026-12-01',
      '2026-12-31',
    );
    expect(out.map((e) => [e.date, e.kind, e.title])).toEqual([
      ['2026-12-03', 'buy_by', 'Pan'],
      ['2026-12-10', 'for_date', 'Mug'],
      ['2026-12-10', 'for_date', 'Pan'],
      ['2026-12-11', 'archive', 'Ana bday'],
    ]);
    expect(out[0]).toMatchObject({ owner: ana, groupIds: ['g1'], type: 'kitchen' });
  });

  it('sale seasons from catalog’s seasonal note, each year in range; price hits as given; range bounds', () => {
    const out = buildCalendar(
      input({
        member: [],
        seasonal: new Map([['p1', 'Usually cheapest in November (about 18% below the yearly average).']]),
        priceHits: [{ date: '2026-11-03', productId: 'p9', title: 'TV', cents: 50000 }],
      }),
      '2026-10-15',
      '2027-11-02',
    );
    expect(out.filter((e) => e.kind === 'sale_season').map((e) => e.date)).toEqual(['2026-11-01', '2027-11-01']);
    expect(out.find((e) => e.kind === 'price_hit')).toMatchObject({ date: '2026-11-03', priceCents: 50000, mine: false });
    expect(buildCalendar(input(), '2027-01-01', '2027-01-31')).toEqual([]);
  });

  it('taken: other members’ unavailable items only; own entries never, even with grabs on the same item', () => {
    const fund = (funded: 'open' | 'funded' | 'bought') => member({ id: `f-${funded}`, title: `Gift ${funded}`, mode: 'group', targetCents: 5000, funded, viewer: 'member', contributors: 1 } as Partial<MemberItem>);
    const out = buildCalendar(
      input({
        own: [own({ id: 'same', title: 'Mine' })],
        // A member row for the viewer's own item id can't happen (A1); this proves the flag is still false for `mine`.
        member: [member({ id: 'same', title: 'Mine' }), member({ id: 'a', title: 'Avail', claim: 'none' }), member({ id: 'r', title: 'Res', claim: 'reserved' }), member({ id: 'b', title: 'Bought', claim: 'bought' }), fund('open'), fund('funded'), fund('bought')],
        seasonal: new Map([['p1', 'Usually cheapest in December.']]),
      }),
      '2026-12-01',
      '2026-12-31',
    );
    const taken = (title: string, mine?: boolean) => out.filter((e) => e.title === title && e.kind !== 'archive' && (mine === undefined || e.mine === mine)).map((e) => e.taken);
    expect(taken('Avail')).toEqual([false]);
    expect(taken('Res')).toEqual([true]);
    expect(taken('Bought')).toEqual([true]);
    expect(taken('Gift open')).toEqual([false]);
    expect(taken('Gift funded')).toEqual([true]);
    expect(taken('Gift bought')).toEqual([true]);
    expect(taken('Mine', true).length).toBeGreaterThan(0);
    for (const e of out.filter((x) => x.mine)) expect(e.taken).toBe(false);
    expect(isTaken(member({ viewer: 'grabber', claim: 'reserved' } as Partial<MemberItem>))).toBe(true);
  });

  it('helpers', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(seasonalMonth('Usually cheapest in March (about 12% below)')).toBe(2);
    expect(seasonalMonth('Headphones usually dip around Black Friday')).toBeNull();
  });
});

describe('GET /api/gifts/calendar', () => {
  it('builds from real data; the owner’s calendar is byte-identical whatever is grabbed', async () => {
    const owner = await user('Owner');
    const fan = await user('Fan');
    const { json: g } = await call(groupsRoute.POST, owner, { body: { name: 'Fam' } });
    await joinGroup(fan.id, g.id);
    // Past occasions.test's fixed 2026-12-26 sweep (shared test DB).
    const day = addDays(new Date().toISOString().slice(0, 10), 60);
    const { json: o } = await call(occasionsRoute.POST, owner, { body: { name: 'Bday', onDate: day } });
    const { json: it } = await call(itemsRoute.POST, owner, { body: { title: 'Wireless headphones', occasionId: o.id, groupIds: [g.id] } });
    const path = `/api/gifts/calendar?from=${addDays(day, -30)}&to=${addDays(day, 30)}`;
    const get = (u: typeof owner) => call(calendarRoute.GET, u, { path });

    const before = await get(owner);
    expect(before.json.map((e: { kind: string }) => e.kind)).toEqual(['for_date', 'archive']);
    expect(before.json[0]).toMatchObject({ mine: true, type: 'headphones', groupIds: [], taken: false });

    await call(grabRoute.POST, fan, { params: { id: it.id }, body: { intent: 'solo' } });
    expect((await get(owner)).text).toBe(before.text);
    // The grabber sees the owner's item plus their own buy-by date.
    const fanView = (await get(fan)).json;
    expect(fanView.map((e: { kind: string }) => e.kind).sort()).toEqual(['archive', 'buy_by', 'for_date']);
    expect(fanView.find((e: { kind: string }) => e.kind === 'for_date')).toMatchObject({ mine: false, owner: { displayName: 'Owner' }, groupIds: [g.id] });
  });

  it('rejects bad ranges (400)', async () => {
    const u = await user();
    expect((await call(calendarRoute.GET, u, { path: '/api/gifts/calendar?from=2026-01-01&to=2028-01-01' })).status).toBe(400);
    expect((await call(calendarRoute.GET, u, { path: '/api/gifts/calendar?from=2026-02-01&to=2026-01-01' })).status).toBe(400);
    expect((await call(calendarRoute.GET, u, { path: '/api/gifts/calendar?from=nope&to=2026-01-01' })).status).toBe(400);
  });
});
