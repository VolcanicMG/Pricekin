import { ApiFailure } from '../api';
import type { AgentSearchResult, AiCard, SuggestionCard } from '@/lib/ai/cards';
import type { MyListingRow, PriceHistory, SearchResult } from '@/lib/types';
import { LONG, type FixtureRoute } from './types';
import { parseQuery } from '@/lib/search/parse';
import type { WebSearchResult } from '@/lib/search/web';
import type { CompareResult, CompareRow } from '@/lib/search/compare';
import type { ProductPage, SavedSearch, Watch } from '@/lib/types';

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
      { id: 'l2', retailer: 'amazon.com', url: null, status: 'blocked', hadAffiliateTag: true, currentCents: 35_999, inStock: true, lastCheckedAt: iso(2 * 3_600_000), viaSearch: true, failReason: 'blocked' },
      { id: 'l3', retailer: 'refurbished-electronics-outlet-store.example.co.uk', url: 'https://refurbished-electronics-outlet-store.example.co.uk/products/wh1000xm6', status: 'ok', hadAffiliateTag: false, currentCents: last('l3'), inStock: true, lastCheckedAt: iso(3 * 3_600_000) },
      { id: 'l6', retailer: 'very-large-catalog-pages.audio-specialists-warehouse.example.com', url: null, status: 'unsupported', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: iso(5 * DAY), failReason: 'too_large' },
      { id: 'l10', retailer: 'amazon.co.uk', url: null, status: 'unsupported', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: null, failReason: 'amazon' },
      { id: 'l7', retailer: 'bestbuy.com', url: null, status: 'error', hadAffiliateTag: false, currentCents: null, inStock: null, lastCheckedAt: iso(2 * 3_600_000), failReason: 'no_product' },
    ],
    searchFallback: true,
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
      otherRetailers: [{ retailer: 'refurbished-electronics-outlet-store.example.co.uk', cents: last('l3'), listingId: 'l3' }, { retailer: 'amazon.com', cents: 35_999, listingId: 'l2', viaSearch: true }],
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
    listings: [{ id: 'l4', retailer: 'walmart.com', url: null, status: 'blocked', hadAffiliateTag: false, currentCents: last('l4'), inStock: true, lastCheckedAt: iso(5 * 3_600_000), viaSearch: true, failReason: 'blocked' }],
    searchFallback: true,
    deal: {
      productId: 'p2', currency: 'USD',
      current: { cents: last('l4'), retailer: 'walmart.com', listingId: 'l4', inStock: true, viaSearch: true },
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
    searchFallback: true,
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
    searchFallback: false,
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

let saved: SavedSearch[] = [
  { id: 's1', q: '4k oled tv under $1000', maxCents: 100_000, aiDiscovery: true, lastRunAt: iso(5 * 3_600_000), nextRunAt: new Date(Date.now() + 19 * 3_600_000).toISOString(), createdAt: iso(20 * DAY), matchCount: 3 },
  { id: 's2', q: LONG.title, maxCents: null, aiDiscovery: false, lastRunAt: null, nextRunAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: iso(DAY), matchCount: 0 },
];
let watches: Watch[] = [
  { productId: 'p1', title: LONG.title, imageId: null, targetPriceCents: 29_900, armed: true, createdAt: iso(30 * DAY), sourceSearchId: null },
  { productId: 'p2', title: PRODUCTS.p2!.title, imageId: null, targetPriceCents: null, armed: false, createdAt: iso(10 * DAY), sourceSearchId: 's1' },
];

let mine: MyListingRow[] = PRODUCTS.p1!.listings.slice(0, 2).concat(PRODUCTS.p1!.listings.slice(3), PRODUCTS.p3!.listings, PRODUCTS['p-amz']!.listings).map((l) => {
  const p = Object.values(PRODUCTS).find((x) => x.listings.some((y) => y.id === l.id))!;
  return { listingId: l.id, productId: p.id, title: p.title, retailer: l.retailer, url: l.url, status: l.status, currentCents: l.currentCents, trackedAt: iso(40 * DAY), lastCheckedAt: l.lastCheckedAt, viaSearch: l.viaSearch, failReason: l.failReason, searchFallback: p.searchFallback };
});

function product(id: string): ProductPage {
  const p = PRODUCTS[id];
  if (!p) throw new ApiFailure('not_found', 'Not found.', 404);
  return p;
}

function search(q: string, ai: boolean): SearchResult {
  const usedAi = ai && !/offline/i.test(q);
  return {
    parsed: usedAi ? { terms: [], category: 'tv', specs: { resolution: '4K', panel: 'OLED' } } : parseQuery(q),
    usedAi,
    results: /nothing/i.test(q)
      ? []
      : Object.values(PRODUCTS).map((p) => ({ productId: p.id, title: p.title, best: p.deal.current, verdict: p.deal.verdict, matchReason: usedAi ? 'AI: category tv, spec 4K' : `Full-text match on "${q.split(' ')[0]}" · typo-tolerant` })),
  };
}

/** v0.17 agent cards: catalog products (verdict + ranges) and checked-but-untracked pages (longest strings). */
function productCard(id: string, reason: string | null): AiCard {
  const p = PRODUCTS[id]!;
  const w = (d: 30 | 90) => p.deal.windows.find((x) => x.days === d);
  return {
    kind: 'product', productId: p.id, title: p.title, imageId: p.imageId, priceCents: p.deal.current?.cents ?? null, currency: 'USD',
    inStock: p.deal.current?.inStock ?? null, retailer: p.deal.current?.retailer ?? null, storeUrl: p.listings[0]?.url ?? null,
    camelUrl: p.externalHistory?.url ?? null, verdict: p.deal.verdict,
    ranges: ([30, 90] as const).flatMap((d) => (w(d) ? [{ days: d, lowCents: w(d)!.lowCents, highCents: w(d)!.highCents }] : [])),
    reason, checkedAt: null, newStore: false,
  };
}
const PAGE_CARDS: AiCard[] = [
  {
    kind: 'page', productId: null, title: 'Sony BRAVIA 8 II 65" QD-OLED 4K HDR Google TV (2026 Model) — Open-Box Certified Excellent Condition with Full Manufacturer Warranty',
    imageId: null, priceCents: 179_999, currency: 'USD', inStock: true, retailer: 'refurbished-electronics-outlet-store.example.co.uk',
    storeUrl: 'https://refurbished-electronics-outlet-store.example.co.uk/products/bravia-8-ii-65', camelUrl: null, verdict: null, ranges: [],
    reason: 'Same panel class as the LG for less; open-box with full warranty, in stock now at a store that ships nationwide, checked minutes ago.',
    checkedAt: iso(4 * 60_000), newStore: true,
  },
  {
    kind: 'page', productId: null, title: 'Samsung 65" S90F OLED 4K Smart TV', imageId: null, priceCents: 149_999, currency: 'USD', inStock: false,
    retailer: 'amazon.com', storeUrl: 'https://www.amazon.com/dp/B0DS90F650', camelUrl: 'https://camelcamelcamel.com/product/B0DS90F650', verdict: null, ranges: [],
    reason: 'Cheapest 65" OLED found, but out of stock right now.', checkedAt: iso(3 * 60_000), newStore: false,
  },
];
function agentSearch(q: string, ai: boolean): AgentSearchResult {
  if (!ai || /offline/i.test(q)) return { ...search(q, ai), cards: null, aiNote: null };
  if (/fallback/i.test(q)) return { ...search(q, false), cards: null, aiNote: "AI search couldn't finish, so these are regular search results." };
  return {
    parsed: parseQuery(q), usedAi: true, results: [], aiNote: null,
    cards: [productCard('p2', 'Tracked here with 90 days of history; today is near its 90-day low.'), ...PAGE_CARDS, productCard('p1', 'Not a TV, but on your watch list and at a good price.')],
  };
}
let suggestions: SuggestionCard[] = PAGE_CARDS.map((c, i) => ({ ...c, reason: null, suggestionId: `sg${i}`, searchId: 's1', q: i ? '65 inch oled tv under $1500' : 'oled tv for the cabin, wall-mounted, with the low-latency game mode and Dolby Vision' }));

/** v0.18 "Find a store link": catalog cards (GET), plus checked pages when the owner asks AI (POST). */
const storeLinks = (ai: boolean) => ({
  cards: [...(ai ? PAGE_CARDS : []), productCard('p1', null), productCard('p2', null)].filter((c) => c.storeUrl && !c.camelUrl),
  aiReady: true, aiNote: null, webReady: true,
});

/** v0.21 web product search: verified pages (our check) and unverified results (blocked store, Amazon, failed). "trouble" / "nothing" in the query pick those states. */
function webSearch(q: string): WebSearchResult {
  if (/trouble/i.test(q)) return { verified: [], unverified: [], trouble: 'Web search engines are rate-limiting right now. Try again in a few minutes.' };
  if (/nothing/i.test(q)) return { verified: [], unverified: [], trouble: null };
  return {
    trouble: null,
    verified: [
      { ...PAGE_CARDS[0]!, reason: null },
      {
        kind: 'page', productId: null, title: 'Sony WH-1000XM5 Wireless Noise Canceling Headphones, Black', imageId: null, priceCents: 27_999, currency: 'USD', inStock: true,
        retailer: 'walmart.com', storeUrl: 'https://www.walmart.com/ip/Sony-WH-1000XM5/1234567890', camelUrl: null, verdict: null, ranges: [], reason: null, checkedAt: iso(60_000), newStore: false,
      },
    ],
    unverified: [
      { url: 'https://www.amazon.com/Sony-WH-1000XM5-Canceling-Headphones-Hands-Free/dp/B09XS7JWHH', title: LONG.title, retailer: 'amazon.com', camelUrl: 'https://camelcamelcamel.com/product/B09XS7JWHH', why: 'amazon' },
      { url: 'https://www.bestbuy.com/site/sony-wh-1000xm5-wireless-noise-canceling-over-the-ear-headphones-black/6505727.p?skuId=6505727', title: 'Sony - WH-1000XM5 Wireless Noise-Canceling Over-the-Ear Headphones - Black', retailer: 'bestbuy.com', camelUrl: null, why: 'blocked' },
      { url: LONG.url, title: 'Sony WH-1000XM6 headphones — open box', retailer: 'example-retailer-with-a-very-long-domain-name.com', camelUrl: null, why: 'failed' },
    ],
  };
}

/** v0.23 "Compare stores": p1 = Exact/Likely table + other results; p2 = nothing found; any other product = engine trouble. */
function compare(productId: string): CompareResult {
  const best = PRODUCTS[productId]?.deal.current?.cents ?? null;
  const row = (r: Omit<CompareRow, 'currency' | 'checkedAt' | 'diffCents' | 'cheapest'>): CompareRow => ({ ...r, currency: 'USD', checkedAt: iso(60_000), diffCents: best === null ? null : r.priceCents - best, cheapest: false });
  if (productId === 'p2') return { matches: [], others: [], bestCents: best, searched: ['LG OLED65C5PUA 65" C5 OLED evo 4K Smart TV'], trouble: null };
  if (!['p1', 'p-1', 'p4'].includes(productId)) return { matches: [], others: [], bestCents: best, searched: ['"0194644098551"'], trouble: 'Web search engines are rate-limiting right now. Try again in a few minutes.' };
  const matches = [
    row({ url: 'https://www.walmart.com/ip/Sony-WH-1000XM6/1234567890', title: 'Sony WH-1000XM6 Wireless Noise Canceling Headphones, Black', retailer: 'walmart.com', priceCents: 32_800, inStock: true, tier: 'exact', verdict: 'buy' }),
    row({ url: 'https://www.audio-specialists-warehouse-outlet.example.com/products/sony-wh1000xm6-black', title: LONG.title, retailer: 'audio-specialists-warehouse-outlet.example.com', priceCents: 34_500, inStock: true, tier: 'likely', verdict: null }),
    row({ url: 'https://www.bhphotovideo.example/c/product/1876543-REG/sony_wh1000xm6_b.html', title: 'Sony WH-1000XM6 Noise-Canceling Wireless Over-Ear Headphones (Black)', retailer: 'bhphotovideo.example', priceCents: 29_999, inStock: false, tier: 'exact', verdict: null }),
  ];
  matches[0]!.cheapest = true;
  return {
    // p4: the daily share covered only the first query
    matches, bestCents: best, searched: ['"0027242923782"'], trouble: productId === 'p4' ? "You're near today's web search share, so only part of this comparison ran. It resets at midnight UTC." : null,
    others: [row({ url: 'https://www.example-retailer-with-a-very-long-domain-name.com/products/sony-wh-1000xm5', title: 'Sony WH-1000XM5 Wireless Headphones (previous generation), Silver', retailer: 'example-retailer-with-a-very-long-domain-name.com', priceCents: 24_800, inStock: true, tier: 'possible', verdict: null })],
  };
}

/** "Add this store": the page joins the product's retailers at once with its checked price. */
function attach(productId: string, url: string) {
  const p = PRODUCTS[productId];
  const r = compare(productId).matches.find((m) => m.url === url);
  if (!r) throw new ApiFailure('conflict', "This page doesn't clearly match the product, so it can't be added here.", 409);
  if (p && !p.listings.some((l) => l.url === url)) {
    p.listings = [...p.listings, { id: `lc${p.listings.length}`, retailer: r.retailer, url, status: 'ok', hadAffiliateTag: false, currentCents: r.priceCents, inStock: r.inStock, lastCheckedAt: iso(30_000) }];
  }
  return { productId, listingId: 'lc' };
}

export const routes: FixtureRoute[] = [
  { method: 'POST', path: /^\/api\/products\/(?<id>[^/]+)\/compare$/, handle: ({ params }) => compare(params.id!) },
  { method: 'GET', path: /^\/api\/items\/[^/]+\/store-links$/, handle: () => storeLinks(false) },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/store-links$/, handle: () => storeLinks(true) },
  { method: 'POST', path: /^\/api\/items\/[^/]+\/store-links\/web$/, handle: () => webSearch('') },
  { method: 'POST', path: /^\/api\/search\/web$/, handle: ({ body }) => webSearch(String((body as { q?: unknown })?.q ?? '')) },
  { method: 'GET', path: /^\/api\/search$/, handle: ({ query }) => agentSearch(query.get('q') ?? '', false) },
  { method: 'POST', path: /^\/api\/search$/, handle: ({ body }) => agentSearch(String((body as { q?: unknown })?.q ?? ''), true) },
  { method: 'GET', path: /^\/api\/saved-searches\/suggestions$/, handle: () => suggestions },
  { method: 'POST', path: /^\/api\/saved-searches\/suggestions\/(?<id>[^/]+)\/track$/, handle: ({ params }) => { suggestions = suggestions.filter((s) => s.suggestionId !== params.id); return { productId: 'p2' }; } },
  { method: 'DELETE', path: /^\/api\/saved-searches\/suggestions\/(?<id>[^/]+)$/, handle: ({ params }) => void (suggestions = suggestions.filter((s) => s.suggestionId !== params.id)) },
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
      const target = (body as { productId?: unknown })?.productId;
      if (typeof target === 'string') return attach(target, url);
      if (/ratelimit/.test(url)) throw new ApiFailure('rate_limited', 'Too many requests.', 429);
      if (/limit/.test(url)) throw new ApiFailure('track_limit', "You're tracking 200 items, the limit. Untrack one to add more.", 409);
      if (!/^https:\/\/(www\.)?(amazon|crutchfield|walmart|target)\./.test(url)) throw new ApiFailure('bad_request', 'Unsupported URL.', 400);
      return { productId: 'p1', listingId: 'l1', ...(/[?&](tag|utm_)/.test(url) ? { cleanedAffiliateTag: true as const } : {}) };
    },
  },
  { method: 'GET', path: /^\/api\/saved-searches$/, handle: () => saved },
  {
    method: 'POST', path: /^\/api\/saved-searches$/,
    handle: ({ body }) => {
      const b = body as Pick<SavedSearch, 'q' | 'maxCents' | 'aiDiscovery'>;
      const s: SavedSearch = { ...b, id: `s${Date.now()}`, lastRunAt: null, nextRunAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: new Date().toISOString(), matchCount: 0 };
      saved = [...saved, s];
      return s;
    },
  },
  { method: 'PATCH', path: /^\/api\/saved-searches\/(?<id>[^/]+)$/, handle: ({ params, body }) => (saved = saved.map((s) => (s.id === params.id ? { ...s, ...(body as object) } : s))).find((s) => s.id === params.id) },
  { method: 'DELETE', path: /^\/api\/saved-searches\/(?<id>[^/]+)$/, handle: ({ params }) => void (saved = saved.filter((s) => s.id !== params.id)) },
  { method: 'POST', path: /^\/api\/saved-searches\/(?<id>[^/]+)\/run$/, handle: ({ params }) => void (saved = saved.map((s) => (s.id === params.id ? { ...s, lastRunAt: new Date().toISOString(), matchCount: s.matchCount + 1 } : s))) },
  { method: 'GET', path: /^\/api\/watches$/, handle: () => watches },
  {
    method: 'PUT', path: /^\/api\/watches\/(?<id>[^/]+)$/,
    handle: ({ params, body }) => {
      const p = product(params.id!);
      const w: Watch = { sourceSearchId: watches.find((x) => x.productId === p.id)?.sourceSearchId ?? null, productId: p.id, title: p.title, imageId: p.imageId, targetPriceCents: (body as { targetPriceCents: number | null }).targetPriceCents, armed: true, createdAt: iso(0) };
      watches = [...watches.filter((x) => x.productId !== p.id), w];
      return w;
    },
  },
  { method: 'DELETE', path: /^\/api\/watches\/(?<id>[^/]+)$/, handle: ({ params }) => void (watches = watches.filter((w) => w.productId !== params.id)) },
];
