import type { CalendarEntry, Group, GroupBudget, GroupDetail, MemberItem, MyGrab, Notification, Occasion, OwnerItem, OwnGrab, RevealAsk, RevealRequestForGrabber } from '@/lib/types';
import { LONG, type FixtureRoute } from './types';

const T = '2026-11-20T15:04:00.000Z';
const me = { id: 'u-me', displayName: 'Ethan' };
const ana = { id: 'u-ana', displayName: 'Ana' };
const max = { id: 'u-max', displayName: LONG.name };

const occasions: Occasion[] = [
  { id: 'o-xmas', name: 'Christmas', onDate: '2026-12-25', recurs: 'yearly', createdAt: T },
  { id: 'o-long', name: LONG.occasion, onDate: '2027-03-14', recurs: null, createdAt: T },
  { id: 'o-past', name: 'Housewarming', onDate: '2026-10-01', recurs: null, createdAt: T },
];

const groups: Group[] = [
  { id: 'g-fam', name: LONG.group, myRole: 'admin', memberCount: 5, createdAt: T },
  { id: 'g-work', name: 'Work friends', myRole: 'member', memberCount: 1, createdAt: T },
];

const base = { notes: '', priority: 3, productId: null, occasionId: null, status: 'active' as const, createdAt: T, pastAt: null, type: null, typeSource: null, product: null, manualPrice: null };
const prod = (cents: number, verdict: 'buy' | 'fair' | 'wait' | 'unknown' = 'fair') => ({ imageId: null, cents, verdict });

// A1: owner items carry item fields only.
const ownerItems: OwnerItem[] = ([
  { ...base, id: 'i-1', title: LONG.title, url: LONG.url, notes: 'Black, not silver. The over-ear ones, not the earbuds.', priority: 5, productId: 'p-1', occasionId: 'o-xmas', groupIds: ['g-fam', 'g-work'], type: 'headphones', typeSource: 'product', product: prod(27999, 'buy') },
  { ...base, id: 'i-2', title: 'Smart speaker for the kitchen', url: 'https://www.amazon.com/Echo-Dot-5th-Gen/dp/B09B8V1LZ3', productId: 'p-amz', occasionId: 'o-long', groupIds: ['g-fam'], type: 'electronics', typeSource: 'rules', product: { imageId: 'img-amz', cents: 7999, verdict: 'fair' as const } },
  { ...base, id: 'i-3', title: 'Wool socks', url: null, priority: 1, groupIds: [], type: 'clothing', typeSource: 'owner', manualPrice: { cents: 1899, store: LONG.store, updatedAt: T } },
  { ...base, id: 'i-6', title: LONG.title, url: 'https://www.crutchfield.com/p_158WH1KM6B/Sony-WH-1000XM6-Black.html', priority: 2, groupIds: ['g-fam'], trackNote: 'track_limit' },
  { ...base, id: 'i-7', title: 'Reading lamp', url: 'https://www.target.com/p/brass-reading-lamp/-/A-90210', priority: 2, groupIds: ['g-work'], trackNote: 'untracked' },
  { ...base, id: 'i-4', title: 'Plant stand', url: null, occasionId: 'o-past', status: 'past', pastAt: T, groupIds: ['g-fam'] },
  { ...base, id: 'i-5', title: LONG.title, url: null, occasionId: 'o-past', status: 'past', pastAt: T, groupIds: ['g-fam'] },
] as (Omit<OwnerItem, 'trackNote' | 'priceCheck'> & Partial<Pick<OwnerItem, 'trackNote' | 'priceCheck'>>)[]).map((i) => ({ trackNote: null, priceCheck: null, ...i }));

const grab = (g: Partial<OwnGrab>): OwnGrab => ({ id: 'gr-1', state: 'reserved', amountCents: null, note: '', createdAt: T, updatedAt: T, wrapped: false, privateNote: '', ...g });
const mbase = {
  url: null, notes: '', priority: 3, productId: null, occasionId: 'o-m', status: 'active' as const, createdAt: T, pastAt: null, groupIds: ['g-fam'],
  type: null, typeSource: null, product: null, manualPrice: null, occasion: { name: 'Christmas', onDate: '2026-12-25' },
};

// Every view-matrix variant, plus long owner/title strings.
const memberItems: MemberItem[] = [
  { ...mbase, id: 'm-1', owner: max, title: LONG.title, url: LONG.url, productId: 'p-1', notes: 'Size M please', type: 'headphones', typeSource: 'product', product: prod(27999, 'buy'), occasion: { name: LONG.occasion, onDate: '2027-03-14' }, mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
  { ...mbase, id: 'm-2', owner: max, title: 'Cast iron pan', type: 'kitchen', typeSource: 'rules', product: { imageId: 'img-1', cents: 4499, verdict: 'wait' as const }, priority: 4, mode: 'solo', targetCents: null, viewer: 'member', claim: 'reserved' },
  { ...mbase, id: 'm-3', owner: max, title: 'Board game', url: 'https://www.amazon.com/dp/B07YQ2RHRB', type: 'toys', typeSource: 'rules', occasion: null, mode: 'solo', targetCents: null, viewer: 'member', claim: 'bought' },
  { ...mbase, id: 'm-4', owner: ana, title: 'Rain jacket', type: 'clothing', typeSource: 'rules', product: prod(12900), mode: 'solo', targetCents: null, viewer: 'grabber', claim: 'reserved', myGrab: grab({ id: 'gr-4', note: 'Check REI sale first' }) },
  { ...mbase, id: 'm-5', owner: ana, title: 'Espresso machine', type: 'kitchen', typeSource: 'owner', product: prod(59900, 'unknown'), occasion: { name: 'Housewarming', onDate: '2026-12-12' }, mode: 'group', targetCents: 59900, funded: 'open', viewer: 'member', contributors: 2 },
  {
    ...mbase, id: 'm-6', owner: ana, title: LONG.title, priority: 5, mode: 'group', targetCents: 34900, funded: 'funded', viewer: 'contributor',
    myGrab: grab({ id: 'gr-6', amountCents: 10000, note: 'Can buy it Friday' }),
    contributors: [
      { displayName: 'Ethan', state: 'reserved', amountCents: 10000, note: 'Can buy it Friday', isMe: true },
      { displayName: LONG.name, state: 'reserved', amountCents: 20000, note: '', isMe: false },
      { displayName: null, state: 'reserved', amountCents: 4900, note: 'Happy to wrap it', isMe: false },
    ],
  },
  // Long list for one member (collapsed sections, "Show more") and the price-hint states: no link, Amazon, other store.
  { ...mbase, id: 'm-10', owner: ana, title: 'Linen apron', mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
  { ...mbase, id: 'm-11', owner: ana, title: 'Brass reading lamp', url: 'https://www.target.com/p/brass-reading-lamp/-/A-90210', mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
  { ...mbase, id: 'm-12', owner: ana, title: 'Kettle', url: 'https://www.amazon.co.uk/dp/B07YQ2RHRB', mode: 'solo', targetCents: null, viewer: 'member', claim: 'bought' },
  { ...mbase, id: 'm-13', owner: ana, title: 'Candle set', manualPrice: { cents: 2450, store: LONG.store, updatedAt: T }, mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
  { ...mbase, id: 'm-14', owner: ana, title: 'Tea sampler', mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
];

const myGrabs: MyGrab[] = [
  { grab: grab({ id: 'gr-4', note: 'Check REI sale first', privateNote: 'Size M, the green one' }), item: { id: 'm-4', title: 'Rain jacket', url: LONG.url, owner: ana, mode: 'solo', status: 'active', occasion: { id: 'o-xmas', name: 'Christmas', onDate: '2026-12-25' }, groupIds: ['g-fam'], product: prod(12900), manualPrice: null } },
  { grab: grab({ id: 'gr-6', amountCents: 10000 }), item: { id: 'm-6', title: LONG.title, url: null, owner: max, mode: 'group', status: 'active', occasion: { id: 'o-long', name: LONG.occasion, onDate: '2027-03-14' }, groupIds: ['g-fam'], product: null, manualPrice: null } },
  { grab: grab({ id: 'gr-9', state: 'bought', wrapped: true }), item: { id: 'm-9', title: 'Scarf', url: null, owner: ana, mode: 'solo', status: 'active', occasion: { id: 'o-xmas', name: 'Christmas', onDate: '2026-12-25' }, groupIds: ['g-fam', 'g-work'], product: prod(3900), manualPrice: { cents: 4200, store: 'Farmers market', updatedAt: T } } },
  { grab: grab({ id: 'gr-7', state: 'bought' }), item: { id: 'm-7', title: 'Bike lights', url: null, owner: ana, mode: 'solo', status: 'removed', occasion: null, groupIds: [], product: null, manualPrice: null } },
  { grab: grab({ id: 'gr-8', state: 'bought' }), item: { id: 'm-8', title: 'Candles', url: null, owner: max, mode: 'solo', status: 'past', occasion: { id: 'o-past', name: 'Housewarming', onDate: '2026-10-01' }, groupIds: ['g-fam'], product: null, manualPrice: null } },
];

// v0.16: asks put to me as a solo grabber (with the asker), and my own asks (names only once accepted).
const reveals: RevealRequestForGrabber[] = [
  { id: 'r-1', item: { id: 'm-4', title: 'Rain jacket', owner: ana }, asker: max, createdAt: T, myAnswer: null },
  { id: 'r-2', item: { id: 'm-9', title: 'Scarf', owner: ana }, asker: { id: 'u-bo', displayName: 'Bo' }, createdAt: T, myAnswer: 'accepted' },
];
const asks: RevealAsk[] = [{ requestId: 'rq-1', itemId: 'm-2', createdAt: T, revealed: { displayName: LONG.name } }];
const budgets: GroupBudget[] = [{ groupId: 'g-fam', minCents: 2000, maxCents: 15000 }];

/** Calendar entries around the requested range's middle month (dates move with the visible month). */
function calendar(from: string): CalendarEntry[] {
  const mid = new Date(`${from}T00:00:00Z`);
  mid.setUTCDate(mid.getUTCDate() + 14);
  const d = (n: number) => `${mid.toISOString().slice(0, 7)}-${String(n).padStart(2, '0')}`;
  const e = (o: Partial<CalendarEntry>): CalendarEntry => ({ date: d(1), kind: 'for_date', title: '', itemId: null, productId: null, mine: false, owner: null, occasion: null, type: null, priceCents: null, groupIds: [], note: null, taken: false, ...o });
  return [
    e({ date: d(1), kind: 'sale_season', title: LONG.title, productId: 'p-1', mine: true, type: 'headphones', priceCents: 27999, note: 'Headphones usually dip around Black Friday; this price is already near that low.' }),
    e({ date: d(3), kind: 'price_hit', title: 'LG 65" C5 OLED evo 4K Smart TV', productId: 'p2', priceCents: 99900, note: 'Hit your target price.' }),
    e({ date: d(12), kind: 'for_date', title: 'Espresso machine', itemId: 'm-5', owner: ana, occasion: 'Housewarming', type: 'kitchen', priceCents: 59900, groupIds: ['g-fam'] }),
    e({ date: d(13), kind: 'archive', title: 'Housewarming', owner: ana, occasion: 'Housewarming', groupIds: ['g-fam'], note: 'Items on this occasion move to Past.' }),
    e({ date: d(18), kind: 'buy_by', title: 'Rain jacket', itemId: 'm-4', owner: ana, occasion: 'Christmas', type: 'clothing', priceCents: 12900, groupIds: ['g-fam'], note: 'Buy by 7 days before Christmas.' }),
    e({ date: d(25), kind: 'for_date', title: LONG.title, itemId: 'i-1', productId: 'p-1', mine: true, occasion: 'Christmas', type: 'headphones', priceCents: 27999 }),
    e({ date: d(25), kind: 'for_date', title: 'Cast iron pan', itemId: 'm-2', owner: max, occasion: 'Christmas', type: 'kitchen', priceCents: 4499, groupIds: ['g-fam'], taken: true }),
    e({ date: d(25), kind: 'for_date', title: LONG.title, itemId: 'm-6', owner: ana, occasion: 'Christmas', type: 'headphones', groupIds: ['g-fam'], taken: true }),
    e({ date: d(25), kind: 'for_date', title: 'Board game', itemId: 'm-3', owner: max, occasion: 'Christmas', type: 'toys', groupIds: ['g-fam'], taken: true }),
    e({ date: d(25), kind: 'for_date', title: 'Rain jacket', itemId: 'm-4', owner: ana, occasion: 'Christmas', type: 'clothing', priceCents: 12900, groupIds: ['g-fam'] }),
    e({ date: d(26), kind: 'archive', title: LONG.occasion, mine: true, occasion: LONG.occasion, note: 'Items on this occasion move to Past.' }),
  ];
}

const notifications: Notification[] = [
  { id: 'n-1', kind: 'price_drop', payload: { productId: 'p-1', title: LONG.title, listingId: 'l-1', retailer: 'crutchfield.com', cents: 27999, previousCents: 34999, targetCents: 30000 }, createdAt: T, readAt: null },
  { id: 'n-2', kind: 'item_removed', payload: { itemId: 'm-7', title: 'Bike lights' }, createdAt: T, readAt: null },
  { id: 'n-3', kind: 'item_unshared', payload: { itemId: 'm-9', title: LONG.title }, createdAt: T, readAt: T },
  { id: 'n-4', kind: 'reveal_requested', payload: { requestId: 'r-1', itemId: 'm-4', title: 'Rain jacket', asker: max }, createdAt: T, readAt: null },
  { id: 'n-5', kind: 'reveal_answered', payload: { requestId: 'rq-1', itemId: 'm-2', title: 'Cast iron pan' }, createdAt: T, readAt: T },
  { id: 'n-6', kind: 'occasion_past', payload: { occasionId: 'o-past', name: 'Housewarming', itemIds: ['i-4', 'i-5'] }, createdAt: T, readAt: null },
  { id: 'n-7', kind: 'member_joined', payload: { groupId: 'g-fam', groupName: LONG.group, member: max }, createdAt: T, readAt: T },
  { id: 'n-8', kind: 'approval_needed', payload: { userId: 'u-x', email: LONG.email, displayName: LONG.name }, createdAt: T, readAt: null },
];

const detail: GroupDetail = {
  ...groups[0]!,
  members: [
    { userId: me.id, displayName: me.displayName, role: 'admin', joinedAt: '2026-01-02T10:00:00Z' },
    { userId: ana.id, displayName: ana.displayName, role: 'member', joinedAt: '2026-02-14T10:00:00Z' },
    { userId: max.id, displayName: max.displayName, role: 'member', joinedAt: '2026-11-01T10:00:00Z' },
  ],
};


const ok = () => ({});

export const routes: FixtureRoute[] = [
  { method: 'GET', path: /^\/api\/items$/, handle: ({ query }) => (query.get('owner') === 'me' ? ownerItems : memberItems) },
  { method: 'POST', path: /^\/api\/items$/, handle: ({ body }) => ({ ...ownerItems[0]!, ...(body as object), id: 'i-new', cleanedAffiliateTag: true }) },
  { method: 'PATCH', path: /^\/api\/items\/(?<id>[^/]+)$/, handle: ({ params, body }) => ({ ...ownerItems.find((i) => i.id === params.id)!, ...(body as object) }) },
  { method: 'DELETE', path: /^\/api\/items\/[^/]+$/, handle: ok },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/relist$/, handle: ok },
  { method: 'POST', path: /^\/api\/items\/(?<id>[^/]+)\/reveal$/, handle: ({ params }): RevealAsk => ({ requestId: 'rq-new', itemId: params.id!, createdAt: new Date().toISOString(), revealed: null }) },
  { method: 'GET', path: /^\/api\/gifts\/calendar$/, handle: ({ query }) => calendar(query.get('from') ?? '2026-12-01') },
  { method: 'GET', path: /^\/api\/budgets$/, handle: () => budgets },
  { method: 'PUT', path: /^\/api\/budgets\/(?<id>[^/]+)$/, handle: ({ params, body }) => ({ groupId: params.id, ...(body as object) }) },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/grab$/, handle: () => grab({}) },
  { method: 'PATCH', path: /^\/api\/items\/[^/]+\/grab$/, handle: () => grab({}) },
  { method: 'DELETE', path: /^\/api\/items\/[^/]+\/grab$/, handle: ok },
  { method: 'GET', path: /^\/api\/grabs$/, handle: () => myGrabs },
  { method: 'GET', path: /^\/api\/reveals$/, handle: ({ query }) => (query.has('asked') ? asks : reveals) },
  { method: 'POST', path: /^\/api\/reveals\/[^/]+\/(answer|withdraw)$/, handle: ok },
  { method: 'GET', path: /^\/api\/groups$/, handle: () => groups },
  { method: 'POST', path: /^\/api\/groups$/, handle: ({ body }) => ({ ...groups[1]!, id: 'g-new', name: (body as { name: string }).name, myRole: 'admin' }) },
  { method: 'GET', path: /^\/api\/groups\/[^/]+$/, handle: () => detail },
  { method: 'PATCH', path: /^\/api\/groups\/[^/]+$/, handle: () => detail },
  { method: 'POST', path: /^\/api\/groups\/[^/]+\/invites$/, handle: () => ({ invite: {}, url: `https://pricekin.example/invite#${'x'.repeat(43)}` }) },
  { method: 'DELETE', path: /^\/api\/groups\/[^/]+\/members\/[^/]+$/, handle: ok },
  { method: 'GET', path: /^\/api\/occasions$/, handle: () => occasions },
  { method: 'POST', path: /^\/api\/occasions$/, handle: ({ body }) => ({ ...occasions[0]!, ...(body as object), id: 'o-new' }) },
  { method: 'PATCH', path: /^\/api\/occasions\/[^/]+$/, handle: ({ body }) => ({ ...occasions[0]!, ...(body as object) }) },
  { method: 'DELETE', path: /^\/api\/occasions\/[^/]+$/, handle: ok },
  { method: 'GET', path: /^\/api\/notifications$/, handle: () => notifications },
  { method: 'POST', path: /^\/api\/notifications\/read$/, handle: ok },
  { method: 'GET', path: /^\/api\/notifications\/vapid-key$/, handle: () => ({ publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' }) },
  { method: 'POST', path: /^\/api\/notifications\/push-subscribe$/, handle: ok },
  { method: 'DELETE', path: /^\/api\/notifications\/push-subscribe$/, handle: ok },
];
