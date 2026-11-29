import type { Group, GroupDetail, MemberItem, MyGrab, Notification, Occasion, OwnerItem, OwnerRevealView, OwnGrab, RevealRequestForGrabber } from '@/lib/types';
import type { SearchMatch } from '../v08';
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

const base = { notes: '', priority: 3, productId: null, occasionId: null, status: 'active' as const, createdAt: T, pastAt: null };

// A1: owner items carry item fields only.
const ownerItems: OwnerItem[] = [
  { ...base, id: 'i-1', title: LONG.title, url: LONG.url, notes: 'Black, not silver. The over-ear ones, not the earbuds.', priority: 5, productId: 'p-1', occasionId: 'o-xmas', mode: 'solo', targetCents: null, groupIds: ['g-fam', 'g-work'] },
  { ...base, id: 'i-2', title: 'Stand mixer', url: null, occasionId: 'o-long', mode: 'group', targetCents: 42999, groupIds: ['g-fam'] },
  { ...base, id: 'i-3', title: 'Wool socks', url: null, priority: 1, mode: 'solo', targetCents: null, groupIds: [] },
  { ...base, id: 'i-4', title: 'Plant stand', url: null, occasionId: 'o-past', status: 'past', pastAt: T, mode: 'solo', targetCents: null, groupIds: ['g-fam'] },
  { ...base, id: 'i-5', title: LONG.title, url: null, occasionId: 'o-past', status: 'past', pastAt: T, mode: 'group', targetCents: null, groupIds: ['g-fam'] },
];

const grab = (g: Partial<OwnGrab>): OwnGrab => ({ id: 'gr-1', state: 'reserved', amountCents: null, note: '', createdAt: T, updatedAt: T, ...g });
const mbase = { url: null, notes: '', priority: 3, productId: null, occasionId: null, status: 'active' as const, createdAt: T, pastAt: null, groupIds: ['g-fam'] };

// Every view-matrix variant, plus long owner/title strings.
const memberItems: MemberItem[] = [
  { ...mbase, id: 'm-1', owner: max, title: LONG.title, url: LONG.url, productId: 'p-1', notes: 'Size M please', mode: 'solo', targetCents: null, viewer: 'member', claim: 'none' },
  { ...mbase, id: 'm-2', owner: max, title: 'Cast iron pan', mode: 'solo', targetCents: null, viewer: 'member', claim: 'reserved' },
  { ...mbase, id: 'm-3', owner: max, title: 'Board game', mode: 'solo', targetCents: null, viewer: 'member', claim: 'bought' },
  { ...mbase, id: 'm-4', owner: ana, title: 'Rain jacket', mode: 'solo', targetCents: null, viewer: 'grabber', claim: 'reserved', myGrab: grab({ id: 'gr-4', note: 'Check REI sale first' }) },
  { ...mbase, id: 'm-5', owner: ana, title: 'Espresso machine', mode: 'group', targetCents: 59900, funded: 'open', viewer: 'member', contributors: 2 },
  {
    ...mbase, id: 'm-6', owner: ana, title: LONG.title, mode: 'group', targetCents: 34900, funded: 'funded', viewer: 'contributor',
    myGrab: grab({ id: 'gr-6', amountCents: 10000, note: 'Can buy it Friday' }),
    contributors: [
      { displayName: 'Ethan', state: 'reserved', amountCents: 10000, note: 'Can buy it Friday', isMe: true },
      { displayName: LONG.name, state: 'reserved', amountCents: 20000, note: '', isMe: false },
      { displayName: null, state: 'reserved', amountCents: 4900, note: 'Happy to wrap it', isMe: false },
    ],
  },
];

const myGrabs: MyGrab[] = [
  { grab: grab({ id: 'gr-4', note: 'Check REI sale first' }), item: { id: 'm-4', title: 'Rain jacket', url: LONG.url, owner: ana, mode: 'solo', status: 'active', occasion: { id: 'o-xmas', name: 'Christmas', onDate: '2026-12-25' } } },
  { grab: grab({ id: 'gr-6', amountCents: 10000 }), item: { id: 'm-6', title: LONG.title, url: null, owner: max, mode: 'group', status: 'active', occasion: { id: 'o-long', name: LONG.occasion, onDate: '2027-03-14' } } },
  { grab: grab({ id: 'gr-7', state: 'bought' }), item: { id: 'm-7', title: 'Bike lights', url: null, owner: ana, mode: 'solo', status: 'removed', occasion: null } },
  { grab: grab({ id: 'gr-8', state: 'bought' }), item: { id: 'm-8', title: 'Candles', url: null, owner: max, mode: 'solo', status: 'past', occasion: { id: 'o-past', name: 'Housewarming', onDate: '2026-10-01' } } },
];

const reveals: RevealRequestForGrabber[] = [
  { id: 'r-1', item: { id: 'm-4', title: LONG.title, owner: max }, createdAt: T, myAnswer: null },
  { id: 'r-2', item: { id: 'm-6', title: 'Espresso machine', owner: ana }, createdAt: T, myAnswer: 'accepted' },
  { id: 'r-3', item: { id: 'm-3', title: 'Board game', owner: ana }, createdAt: T, myAnswer: 'declined' },
];

const notifications: (Notification | SearchMatch)[] = [
  { id: 'n-sm', kind: 'search_match', payload: { searchId: 's1', q: '4k oled tv under $1000', productId: 'p2', title: 'LG 65" C5 OLED evo 4K Smart TV' }, createdAt: T, readAt: null },
  { id: 'n-1', kind: 'price_drop', payload: { productId: 'p-1', title: LONG.title, listingId: 'l-1', retailer: 'crutchfield.com', cents: 27999, previousCents: 34999, targetCents: 30000 }, createdAt: T, readAt: null },
  { id: 'n-2', kind: 'item_removed', payload: { itemId: 'm-7', title: 'Bike lights' }, createdAt: T, readAt: null },
  { id: 'n-3', kind: 'item_unshared', payload: { itemId: 'm-9', title: LONG.title }, createdAt: T, readAt: T },
  { id: 'n-4', kind: 'reveal_requested', payload: { requestId: 'r-1', itemId: 'm-4', title: 'Rain jacket' }, createdAt: T, readAt: null },
  { id: 'n-5', kind: 'reveal_answered', payload: { requestId: 'r-9', itemId: 'i-1', title: LONG.title }, createdAt: T, readAt: T },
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

// A2: same shape whatever the grabber count; i-1 has an answer, i-2 an open request, others none.
const revealView = (id: string): OwnerRevealView | null =>
  id === 'i-1' ? { requestId: 'rq-1', createdAt: T, accepted: [{ displayName: LONG.name }] }
    : id === 'i-2' ? { requestId: 'rq-2', createdAt: T, accepted: [] }
      : null;

const ok = () => ({});

export const routes: FixtureRoute[] = [
  { method: 'GET', path: /^\/api\/items$/, handle: ({ query }) => (query.get('owner') === 'me' ? ownerItems : memberItems) },
  { method: 'POST', path: /^\/api\/items$/, handle: ({ body }) => ({ ...ownerItems[0]!, ...(body as object), id: 'i-new', cleanedAffiliateTag: true }) },
  { method: 'PATCH', path: /^\/api\/items\/(?<id>[^/]+)$/, handle: ({ params, body }) => ({ ...ownerItems.find((i) => i.id === params.id)!, ...(body as object) }) },
  { method: 'DELETE', path: /^\/api\/items\/[^/]+$/, handle: ok },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/relist$/, handle: ok },
  { method: 'GET', path: /^\/api\/items\/(?<id>[^/]+)\/reveal$/, handle: ({ params }) => revealView(params.id!) },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/reveal$/, handle: (): OwnerRevealView => ({ requestId: 'rq-new', createdAt: new Date().toISOString(), accepted: [] }) },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/grab$/, handle: () => grab({}) },
  { method: 'PATCH', path: /^\/api\/items\/[^/]+\/grab$/, handle: () => grab({}) },
  { method: 'DELETE', path: /^\/api\/items\/[^/]+\/grab$/, handle: ok },
  { method: 'GET', path: /^\/api\/grabs$/, handle: () => myGrabs },
  { method: 'GET', path: /^\/api\/reveals$/, handle: () => reveals },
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
