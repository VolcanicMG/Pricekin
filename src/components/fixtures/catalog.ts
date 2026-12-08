import { ApiFailure } from '../api';
import type { MyListingRow, PriceHistory } from '@/lib/types';
import { LONG, type FixtureRoute } from './types';
import type { DealStats, FindStoresStatus, ManualEntry, ManualEntryPage, ManualPrice, ProductPage, StoreSearch, Watch } from '@/lib/types';

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

// Deterministic LCG so the chart shape is stable across reloads.
let seed = 42;
const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);

/** Change-points only: a new price every 2-9 days, drifting around `base`. */
function walk(listingId: string, days: number, base: number): PriceHistory['points'] {
  const pts: PriceHistory['points'] = [];
  let cents = base;
  for (let d = days; d >= 0; d -= 2 + Math.floor(rand() * 8)) {
    cents = Math.max(base * 0.7, Math.min(base * 1.15, cents + Math.round((rand() - 0.5) * base * 0.12)));
    pts.push({ listingId, at: iso(d * DAY), cents: Math.round(cents / 100) * 100 - 1 });
  }
  return pts;
}

const HISTORY: Record<string, PriceHistory['points']> = {
  p1: [...walk('l1', 120, 34_900), ...walk('l2', 120, 36_900), ...walk('l3', 95, 33_900)],
  p2: walk('l4', 120, 89_900),
  p3: [{ listingId: 'l5', at: iso(3 * DAY), cents: 12_999 }, { listingId: 'l5', at: iso(1 * DAY), cents: 11_999 }],
  'p-amz': [{ listingId: 'l9', at: iso(25 * DAY), cents: 7999 }, { listingId: 'l9', at: iso(12 * DAY), cents: 4999 }, { listingId: 'l9', at: iso(5 * 3_600_000), cents: 7999 }],
};
const last = (id: string) => HISTORY[id === 'l4' ? 'p2' : id === 'l5' ? 'p3' : 'p1']!.filter((p) => p.listingId === id).at(-1)!.cents;

const PRODUCTS: Record<string, ProductPage> = {
  p1: {
    externalHistory: { label: 'camelcamelcamel', url: 'https://camelcamelcamel.com/product/B0DXYZ1234' },
    id: 'p1', title: LONG.title, brand: 'Sony', category: 'headphones', gtin: '0027242923782', model: 'WH1000XM6/B', unitQty: null, unitKind: null, imageId: null,
    listings: [
      { id: 'l1', retailer: 'crutchfield.com', url: 'https://www.crutchfield.com/p_sony-wh1000xm6.html', status: 'ok', hadAffiliateTag: false, currentCents: last('l1'), inStock: true, lastCheckedAt: iso(40 * 60_000) },
      { id: 'l2', retailer: 'amazon.com', url: null, status: 'blocked', hadAffiliateTag: true, currentCents: 35_999, inStock: true, lastCheckedAt: iso(2 * 3_600_000), failReason: 'blocked' },
      { id: 'l3', retailer: 'refurbished-electronics-outlet-store.example.co.uk', url: 'https://refurbished-electronics-outlet-store.example.co.uk/products/wh1000xm6', status: 'ok', hadAffiliateTag: false, currentCents: last('l3'), inStock: true, lastCheckedAt: iso(3 * 3_600_000) },
      { id: 'l6', retailer: 'very-large-catalog-pages.audio-specialists-warehouse.example.com', url: null, status: 'unsupported', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: iso(5 * DAY), failReason: 'too_large' },
      { id: 'l10', retailer: 'amazon.co.uk', url: null, status: 'unsupported', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: null, failReason: 'amazon' },
      { id: 'l7', retailer: 'bestbuy.com', url: null, status: 'error', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: iso(2 * 3_600_000), failReason: 'no_product' },
    ],
    deal: {
      productId: 'p1', currency: 'USD',
      current: { cents: last('l1'), retailer: 'crutchfield.com', listingId: 'l1', inStock: true },
      listCents: 44_999,
      windows: [
        { days: 30, lowCents: 31_900, medianCents: 34_900, highCents: 37_900, points: 14 },
        { days: 90, lowCents: 29_900, medianCents: 34_900, highCents: 39_900, points: 41 },
      ],
      percentile365: 18,
      fakeSale: null,
      otherRetailers: [{ retailer: 'refurbished-electronics-outlet-store.example.co.uk', cents: last('l3'), listingId: 'l3' }, { retailer: 'amazon.com', cents: 35_999, listingId: 'l2' }],
      seasonal: 'Headphones usually dip around Black Friday; this price is already near that low.',
      verdict: 'buy',
      reasons: [
        'Now $339.99 at crutchfield.com — 3% below the 90-day median of $349.00.',
        'In the bottom 18% of prices seen in the last 120 days.',
        'Within $40 of the 90-day low ($299.00 on an earlier sale).',
        'Ignoring listings that are blocked or out of stock.',
      ],
      historyDays: 120,
    },
  },
  p2: {
    externalHistory: null,
    id: 'p2', title: 'LG 65" C5 OLED evo 4K Smart TV', brand: 'LG', category: 'tv', gtin: null, model: 'OLED65C5PUA', unitQty: null, unitKind: null, imageId: null,
    listings: [{ id: 'l4', retailer: 'walmart.com', url: null, status: 'blocked', hadAffiliateTag: false, currentCents: last('l4'), inStock: true, lastCheckedAt: iso(5 * 3_600_000), failReason: 'blocked' }],
    deal: {
      productId: 'p2', currency: 'USD',
      current: { cents: last('l4'), retailer: 'walmart.com', listingId: 'l4', inStock: true },
      listCents: 249_999,
      windows: [
        { days: 30, lowCents: 84_900, medianCents: 89_900, highCents: 99_900, points: 9 },
        { days: 90, lowCents: 79_900, medianCents: 89_900, highCents: 99_900, points: 30 },
      ],
      percentile365: 71,
      fakeSale: { flagged: true, reason: 'The "was $2,499.99" list price was never observed; the highest real price in 120 days is $999.' },
      otherRetailers: [],
      seasonal: null,
      verdict: 'wait',
      reasons: ['Now above the 90-day median of $899.00.', 'The advertised discount is against a list price we never saw.'],
      historyDays: 120,
    },
  },
  // v0.22: an Amazon /dp/ page read like any store (page price, image, verdict) plus the camelcamelcamel extra
  'p-amz': {
    externalHistory: { label: 'camelcamelcamel', url: 'https://camelcamelcamel.com/product/B09B8V1LZ3' },
    id: 'p-amz', title: 'Amazon Echo Dot (5th gen), Vibrant sounding speaker, Great for bedrooms, dining rooms and offices, Designed for Alexa+, Charcoal', brand: null, category: null, gtin: null, model: null, unitQty: null, unitKind: null, imageId: 'img-amz',
    listings: [
      { id: 'l9', retailer: 'amazon.com', url: 'https://www.amazon.com/dp/B09B8V1LZ3', status: 'ok', hadAffiliateTag: true, currentCents: 7999, inStock: true, lastCheckedAt: iso(5 * 3_600_000) },
    ],
    deal: {
      productId: 'p-amz', currency: 'USD', current: { cents: 7999, retailer: 'amazon.com', listingId: 'l9', inStock: true }, listCents: null,
      windows: [{ days: 30, lowCents: 4999, medianCents: 7999, highCents: 7999, points: 4 }],
      percentile365: 52, fakeSale: null, otherRetailers: [], seasonal: null,
      verdict: 'fair', reasons: ['Now $79.99 at amazon.com, at its 30-day median.', 'Was $49.99 twelve days ago.'], historyDays: 30,
    },
  },
  p3: {
    externalHistory: null,
    id: 'p3', title: 'Anker 737 Power Bank (PowerCore 24K)', brand: 'Anker', category: 'accessories', gtin: '0194644098551', model: 'A1289', unitQty: null, unitKind: null, imageId: null,
    listings: [
      { id: 'l5', retailer: 'target.com', url: 'https://www.target.com/p/-/A-1', status: 'ok', hadAffiliateTag: false, currentCents: 11_999, inStock: false, lastCheckedAt: iso(DAY) },
      { id: 'l8', retailer: 'costco.com', url: null, status: 'error', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: iso(3 * 3_600_000), failReason: 'network' },
    ],
    deal: {
      productId: 'p3', currency: 'USD', current: { cents: 11_999, retailer: 'target.com', listingId: 'l5', inStock: false }, listCents: null,
      windows: [], percentile365: null, fakeSale: null, otherRetailers: [], seasonal: null,
      verdict: 'unknown', reasons: ['Only 3 days of price history so far.'], historyDays: 3,
    },
  },
};

// Stress product for theme mockups: 300-char title, prices scaled so `current` is $1,234,567.89.
const TITLE_300 = `${LONG.title} — Bundle with Hard Carrying Case, Airplane Adapter, USB-C Cable and Two-Year Extended Warranty Coverage Plan`.slice(0, 300);
const K = 123_456_789 / PRODUCTS.p1!.deal.current!.cents;
const big = (c: number) => Math.round(c * K);
HISTORY.p4 = HISTORY.p1!.map((p) => ({ ...p, cents: big(p.cents) }));
PRODUCTS.p4 = {
  ...PRODUCTS.p1!,
  id: 'p4',
  title: TITLE_300,
  listings: PRODUCTS.p1!.listings.map((l) => ({ ...l, currentCents: l.currentCents === null ? null : big(l.currentCents) })),
  deal: {
    ...PRODUCTS.p1!.deal,
    productId: 'p4',
    current: { ...PRODUCTS.p1!.deal.current!, cents: 123_456_789 },
    listCents: big(PRODUCTS.p1!.deal.listCents!),
    windows: PRODUCTS.p1!.deal.windows.map((w) => ({ ...w, lowCents: big(w.lowCents), medianCents: big(w.medianCents), highCents: big(w.highCents) })),
    otherRetailers: PRODUCTS.p1!.deal.otherRetailers.map((o) => ({ ...o, cents: big(o.cents) })),
  },
};

let watches: Watch[] = [
  { productId: 'p1', title: LONG.title, imageId: null, targetPriceCents: 29_900, armed: true, createdAt: iso(30 * DAY) },
  { productId: 'p2', title: PRODUCTS.p2!.title, imageId: null, targetPriceCents: null, armed: false, createdAt: iso(10 * DAY) },
];

let mine: MyListingRow[] = PRODUCTS.p1!.listings.slice(0, 2).concat(PRODUCTS.p1!.listings.slice(3), PRODUCTS.p3!.listings, PRODUCTS['p-amz']!.listings).map((l) => {
  const p = Object.values(PRODUCTS).find((x) => x.listings.some((y) => y.id === l.id))!;
  return { listingId: l.id, productId: p.id, title: p.title, retailer: l.retailer, url: l.url, status: l.status, currentCents: l.currentCents, trackedAt: iso(40 * DAY), lastCheckedAt: l.lastCheckedAt, failReason: l.failReason };
});

// v0.26 manual entries: one with a long title/store and a reached target, one without any price yet.
const mp = (daysAgo: number, cents: number, note = ''): ManualPrice => ({ observedAt: iso(daysAgo * DAY), cents, inStock: true, listCents: null, note });
let manual: ManualEntryPage[] = [
  { id: 'm1', title: LONG.title, store: LONG.store, url: LONG.url, notes: 'In-store only. Ask for the floor model.', targetPriceCents: 25_000, createdAt: iso(40 * DAY), prices: [mp(1, 24_999, 'Weekend flyer'), mp(12, 27_999), mp(38, 29_999)], current: null, targetReached: false, deal: null as unknown as DealStats },
  { id: 'm2', title: 'Hand-thrown ceramic mug', store: 'Etsy seller', url: null, notes: '', targetPriceCents: null, createdAt: iso(2 * DAY), prices: [], current: null, targetReached: false, deal: null as unknown as DealStats },
];
function manualPage(e: ManualEntryPage): ManualEntryPage {
  const current = e.prices[0] ?? null;
  const deal: DealStats = {
    productId: e.id, currency: 'USD', current: current && { cents: current.cents, retailer: e.store || 'Manual', listingId: e.id, inStock: current.inStock }, listCents: null,
    windows: current ? [{ days: 30, lowCents: 24_999, medianCents: 27_999, highCents: 27_999, points: 2 }] : [], percentile365: null, fakeSale: null, otherRetailers: [], seasonal: null,
    verdict: 'unknown', historyDays: current ? 38 : 0, reasons: current ? ['Only 38 days of price history so far, so the verdict leans on the list price and other retailers.'] : ['No price has been recorded for this product yet.'],
  };
  return { ...e, current, targetReached: !!current && e.targetPriceCents !== null && current.cents <= e.targetPriceCents, deal };
}
const manualRow = (e: ManualEntryPage): ManualEntry => {
  const p = manualPage(e);
  return { id: p.id, title: p.title, store: p.store, url: p.url, notes: p.notes, targetPriceCents: p.targetPriceCents, createdAt: p.createdAt, current: p.current, targetReached: p.targetReached };
};
function manualOr404(id: string): ManualEntryPage {
  const e = manual.find((x) => x.id === id);
  if (!e) throw new ApiFailure('not_found', 'Not found.', 404);
  return e;
}

function product(id: string): ProductPage {
  const p = PRODUCTS[id];
  if (!p) throw new ApiFailure('not_found', 'Not found.', 404);
  return p;
}

// v0.31 "Find other stores": one finished look-up with the longest real store name and URL (overflow check)
let storeSearch: StoreSearch | null = null;
const finishedSearch = (): StoreSearch => ({
  id: 'ss1', state: 'done', found: 4, checked: 4, unmatched: 2, failReason: null,
  suggestions: [
    { id: 'sg1', url: LONG.url, store: LONG.store, retailer: 'example-retailer-with-a-very-long-domain-name.com', priceCents: 32999, inStock: true, matchedOn: 'gtin' },
    { id: 'sg2', url: 'https://www.target.com/p/sony-wh-1000xm6/-/A-90000001', store: 'Target', retailer: 'target.com', priceCents: 34999, inStock: false, matchedOn: 'title' },
  ],
});
export const routes: FixtureRoute[] = [
  {
    method: 'GET', path: /^\/api\/products\/(?<id>[^/]+)\/find-stores$/,
    handle: (): FindStoresStatus => ({ enabled: true, remainingToday: 9, latest: storeSearch }),
  },
  { method: 'POST', path: /^\/api\/products\/(?<id>[^/]+)\/find-stores$/, handle: () => ((storeSearch = { ...finishedSearch(), state: 'searching', found: 0, checked: 0, unmatched: 0, suggestions: [] }), { id: 'ss1' }) },
  {
    method: 'GET', path: /^\/api\/products\/(?<id>[^/]+)\/find-stores\/(?<sid>[^/]+)$/,
    // each poll moves the fake look-up along: searching → checking → done
    handle: (): StoreSearch => {
      if (!storeSearch) throw new ApiFailure('not_found', 'Not found.', 404);
      if (storeSearch.state === 'searching') storeSearch = { ...storeSearch, state: 'checking', found: 4, checked: 1 };
      else if (storeSearch.state === 'checking') storeSearch = finishedSearch();
      return storeSearch;
    },
  },
  { method: 'DELETE', path: /^\/api\/products\/(?<id>[^/]+)\/find-stores\/(?<sid>[^/]+)$/, handle: () => void (storeSearch = null) },
  { method: 'POST', path: /^\/api\/products\/(?<id>[^/]+)\/listings$/, handle: () => ({ listingId: 'l99' }) },
  { method: 'GET', path: /^\/api\/products\/(?<id>[^/]+)$/, handle: ({ params }) => product(params.id!) },
  {
    method: 'GET', path: /^\/api\/products\/(?<id>[^/]+)\/history$/,
    handle: ({ params, query }): PriceHistory => {
      product(params.id!);
      const from = NOW - Number(query.get('days') ?? 90) * DAY;
      return { points: HISTORY[params.id!]!.filter((p) => Date.parse(p.at) >= from) };
    },
  },
  { method: 'GET', path: /^\/api\/listings$/, handle: () => mine },
  { method: 'POST', path: /^\/api\/listings\/(?<id>[^/]+)\/recheck$/, handle: ({ params }) => void (mine = mine.map((l) => (l.listingId === params.id ? { ...l, status: 'error' as const } : l))) },
  { method: 'DELETE', path: /^\/api\/listings\/(?<id>[^/]+)\/track$/, handle: ({ params }) => void (mine = mine.filter((l) => l.listingId !== params.id)) },
  {
    method: 'POST', path: /^\/api\/track$/,
    handle: ({ body }) => {
      const url = String((body as { url?: unknown })?.url ?? '');
      if (/ratelimit/.test(url)) throw new ApiFailure('rate_limited', 'Too many requests.', 429);
      if (/limit/.test(url)) throw new ApiFailure('track_limit', "You're tracking 200 items, the limit. Untrack one to add more.", 409);
      if (!/^https:\/\/(www\.)?(amazon|crutchfield|walmart|target)\./.test(url)) throw new ApiFailure('bad_request', 'Unsupported URL.', 400);
      return { productId: 'p1', listingId: 'l1', ...(/[?&](tag|utm_)/.test(url) ? { cleanedAffiliateTag: true as const } : {}) };
    },
  },
  { method: 'GET', path: /^\/api\/watches$/, handle: () => watches },
  {
    method: 'PUT', path: /^\/api\/watches\/(?<id>[^/]+)$/,
    handle: ({ params, body }) => {
      const p = product(params.id!);
      const w: Watch = { productId: p.id, title: p.title, imageId: p.imageId, targetPriceCents: (body as { targetPriceCents: number | null }).targetPriceCents, armed: true, createdAt: iso(0) };
      watches = [...watches.filter((x) => x.productId !== p.id), w];
      return w;
    },
  },
  { method: 'DELETE', path: /^\/api\/watches\/(?<id>[^/]+)$/, handle: ({ params }) => void (watches = watches.filter((w) => w.productId !== params.id)) },
  { method: 'GET', path: /^\/api\/manual$/, handle: () => manual.map(manualRow) },
  {
    method: 'POST', path: /^\/api\/manual$/,
    handle: ({ body }) => {
      const b = body as { title?: string; store?: string; url?: string | null; notes?: string; targetPriceCents?: number | null; price?: { cents: number }; fromListingId?: string };
      const from = b.fromListingId ? mine.find((l) => l.listingId === b.fromListingId) : undefined;
      const e: ManualEntryPage = {
        id: `m${manual.length + 1}`, title: b.title ?? from?.title ?? 'Untitled', store: b.store ?? from?.retailer ?? '', url: b.url ?? from?.url ?? null, notes: b.notes ?? '',
        targetPriceCents: b.targetPriceCents ?? null, createdAt: iso(0), prices: b.price ? [mp(0, b.price.cents)] : from?.currentCents != null ? [mp(0, from.currentCents)] : [],
        current: null, targetReached: false, deal: null as unknown as DealStats,
      };
      manual = [...manual, e];
      return manualRow(e);
    },
  },
  { method: 'GET', path: /^\/api\/manual\/(?<id>[^/]+)$/, handle: ({ params }) => manualPage(manualOr404(params.id!)) },
  {
    method: 'PATCH', path: /^\/api\/manual\/(?<id>[^/]+)$/,
    handle: ({ params, body }) => {
      const e = { ...manualOr404(params.id!), ...(body as object) };
      manual = manual.map((x) => (x.id === e.id ? e : x));
      return manualRow(e);
    },
  },
  { method: 'DELETE', path: /^\/api\/manual\/(?<id>[^/]+)$/, handle: ({ params }) => void (manual = manual.filter((x) => x.id !== params.id)) },
  {
    method: 'POST', path: /^\/api\/manual\/(?<id>[^/]+)\/prices$/,
    handle: ({ params, body }) => {
      const b = body as { cents: number; inStock?: boolean; listCents?: number | null; note?: string; observedAt?: string };
      const e = manualOr404(params.id!);
      const p: ManualPrice = { observedAt: b.observedAt ?? iso(0), cents: b.cents, inStock: b.inStock ?? true, listCents: b.listCents ?? null, note: b.note ?? '' };
      const next = { ...e, prices: [...e.prices, p].sort((a, c) => c.observedAt.localeCompare(a.observedAt)) };
      manual = manual.map((x) => (x.id === e.id ? next : x));
      return manualRow(next);
    },
  },
  {
    method: 'DELETE', path: /^\/api\/manual\/(?<id>[^/]+)\/prices$/,
    handle: ({ params, query }) => {
      const e = manualOr404(params.id!);
      manual = manual.map((x) => (x.id === e.id ? { ...e, prices: e.prices.filter((p) => p.observedAt !== query.get('at')) } : x));
    },
  },
];
