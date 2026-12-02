import 'server-only';
import type { AiCard } from '@/lib/ai/cards';
import { query } from '@/lib/db';
import { externalHistoryFor } from '@/lib/deals/product';
import { visibleListing } from '@/lib/deals/visibility';
import { HttpError } from '@/lib/http/errors';
import { CheckRefused, checkProductUrl, knownStores, storePageImage, type CheckedPage } from '@/lib/ingest/checkUrl';
import { cleanText } from '@/lib/ingest/clean';
import { amazonAsin, amazonProductUrl, camelUrlFor } from '@/lib/ingest/cleanUrl';
import { MAX_QUERY_TITLE, type SearchHit, type SearchSource } from '@/lib/ingest/searchMatch';
import { searchConfig, takeQuery, untakeQuery } from '@/lib/ingest/searchPrice';
import { SearchUnavailable, searxngBaseUrl, searxngSource } from '@/lib/ingest/searxngSource';
import { filterProductHits, type WebCandidate } from './webFilter';

/** `app_settings` key of the admin's web product search toggle (`{ enabled }`, default on). */
export const WEB_SEARCH_KEY = 'web_search';
/** Page checks per search, run this many at a time, inside this wall clock. */
export const WEB_LIMITS = { checks: 6, checkConcurrency: 3, checkWallMs: 25_000, imageMs: 8_000, searxngConcurrency: 2, slotWaitMs: 10_000 } as const;
/** Per user per UTC day: this share of SearXNG's daily budget, at least `USER_DAY_MIN`, so one member can't starve the rest. */
export const USER_DAY_SHARE = 0.25;
export const USER_DAY_MIN = 20;
const TITLE_MAX = 200;

/**
 * Stores whose pages wall automatic checks (bot walls, connection resets): never page-checked from web search, to save
 * time. Amazon `/dp/` pages are read (v0.22). Walmart isn't here: it serves pages to standard headers (v0.21).
 */
export const BLOCKED_STORES: ReadonlySet<string> = new Set(['target.com', 'bestbuy.com', 'costco.com', 'homedepot.com', 'lowes.com']);

/** Why an unverified result has no price. */
export type WebMiss = 'amazon' | 'blocked' | 'failed' | 'unchecked';
/** A search-found product page we could not verify: search-result text only (plain text, capped), never a price. */
export type WebHit = { url: string; title: string; retailer: string; camelUrl: string | null; why: WebMiss };
/** `POST /api/search/web` (and the web part of "Find a store link"). `trouble` is a user-facing note when the search itself failed. */
export type WebSearchResult = { verified: AiCard[]; unverified: WebHit[]; trouble: string | null };

export const TROUBLE = {
  engines: 'Web search engines are rate-limiting right now. Try again in a few minutes.',
  down: "Web search isn't reachable right now. Try again later.",
  budget: "Today's web search budget is used up. It resets at midnight UTC.",
  busy: 'Web search is busy right now. Try again in a moment.',
  share: "You're near today's web search share, so only part of this comparison ran. It resets at midnight UTC.",
} as const;

/**
 * Whether web product search is available in this (app) process: `SEARXNG_URL` is set and valid here (operator env,
 * `.env.search`), and the admin toggle isn't off. Unset means hidden, not the compose default.
 */
export async function webSearchConfig(): Promise<{ configured: boolean; enabled: boolean; host: string | null }> {
  let host: string | null = null;
  if (process.env.SEARXNG_URL?.trim()) {
    try {
      host = new URL(searxngBaseUrl()).host;
    } catch {
      host = null;
    }
  }
  const [r] = await query<{ value: { enabled?: unknown } | null }>('select value from app_settings where key = $1', [WEB_SEARCH_KEY]);
  return { configured: host !== null, enabled: r?.value?.enabled !== false, host };
}

/** True when the Search page and "Find a store link" should offer web results. */
export async function webSearchOn(): Promise<boolean> {
  const c = await webSearchConfig();
  return c.configured && c.enabled;
}

/** Seams for tests: the SearXNG source and the page check. */
export const webDeps: { source: () => SearchSource; check: (url: string, signal: AbortSignal) => Promise<CheckedPage> } = {
  source: () => searxngSource(),
  check: checkProductUrl,
};

// ponytail: in-process counters (single Next process, as H2; a restart resets today's shares); Postgres if we ever run more than one.
const daily = new Map<string, { day: string; n: number }>();
let inFlight = 0;
const waiting: (() => void)[] = [];

/** Test hook: forget per-user counters. */
export function __resetWebSearchForTests(): void {
  daily.clear();
}

const utcDay = () => new Date().toISOString().slice(0, 10);

/** Today's web-search share for one user: 25 % of SearXNG's daily budget, at least 20. */
export const userDayLimit = (budget: number): number => Math.max(USER_DAY_MIN, Math.floor(budget * USER_DAY_SHARE));

/** How many of today's web searches this user has left (v0.23: compare checks it covers all its queries first). */
export function userDayLeft(userId: string, budget: number): number {
  const cur = daily.get(userId);
  return Math.max(0, userDayLimit(budget) - (cur?.day === utcDay() ? cur.n : 0));
}

/** Takes one of the user's searches for today (on top of the `expensive` rate tier). @throws HttpError 429 over the share. */
export function takeUserDay(userId: string, budget: number): void {
  const day = utcDay();
  const cur = daily.get(userId);
  const n = cur?.day === day ? cur.n : 0;
  const limit = userDayLimit(budget);
  if (n >= limit) throw new HttpError('rate_limited', 429, `You've run ${limit} web searches today, your share of this server's budget. It resets at midnight UTC.`);
  daily.delete(userId);
  daily.set(userId, { day, n: n + 1 });
  if (daily.size > 50_000) daily.delete(daily.keys().next().value!);
}

/** Gives back one of the user's searches (the search never ran). */
function untakeUserDay(userId: string): void {
  const cur = daily.get(userId);
  if (cur && cur.day === utcDay() && cur.n > 0) cur.n--;
}

/** Thrown when no SearXNG slot frees up within `slotWaitMs`. */
class SlotTimeout extends Error {}

/**
 * At most two interactive queries to SearXNG at once (no 8 s spacing for people waiting on a page). The wait for a slot
 * ends with the request (`signal`) or after `slotWaitMs` (SlotTimeout).
 */
async function withSearxngSlot<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  const giveUp = AbortSignal.any([signal, AbortSignal.timeout(WEB_LIMITS.slotWaitMs)]);
  while (inFlight >= WEB_LIMITS.searxngConcurrency) {
    await new Promise<void>((resolve, reject) => {
      const w = () => { giveUp.removeEventListener('abort', onAbort); resolve(); };
      const onAbort = () => {
        waiting.splice(waiting.indexOf(w) >>> 0, 1);
        reject(signal.aborted ? signal.reason : new SlotTimeout());
      };
      if (giveUp.aborted) return onAbort();
      waiting.push(w);
      giveUp.addEventListener('abort', onAbort, { once: true });
    });
  }
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

/** The user's query as sent: control/format chars dropped, whitespace collapsed, ≤120 chars. Nothing else is added. */
export function webQuery(q: string): string {
  return q.normalize('NFC').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_TITLE).trim();
}

/** Of these retailers, the ones known to wall checks: the static list, or this viewer's listings there blocked and none ok (A7). */
export async function blockedStores(retailers: string[], viewerId: string): Promise<Set<string>> {
  const out = new Set(retailers.filter((r) => BLOCKED_STORES.has(r)));
  const rest = [...new Set(retailers.filter((r) => !out.has(r)))];
  if (!rest.length) return out;
  const rows = await query<{ r: string }>(
    `select r from unnest($1::text[]) r
      where exists (select 1 from listings l where l.retailer = r and ${visibleListing('$2')}
                      and (l.status = 'blocked' or l.fail_reason in ('blocked', 'robots')))
        and not exists (select 1 from listings l where l.retailer = r and l.status = 'ok' and ${visibleListing('$2')})`,
    [rest, viewerId],
  );
  for (const x of rows) out.add(x.r);
  return out;
}

/** Runs `fn` over `items`, `n` at a time, in order. */
export async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

const missOf = (err: unknown): WebMiss => (err instanceof CheckRefused && err.code === 'blocked' ? 'blocked' : 'failed');

/** A verified page as the shared card (same shape as AI page cards; Track / Add to wishlist in the UI). */
function pageCard(page: CheckedPage): AiCard {
  return {
    kind: 'page', productId: null, title: page.title, imageId: null, priceCents: page.priceCents, currency: page.currency, inStock: page.inStock,
    retailer: page.retailer, storeUrl: page.url, camelUrl: externalHistoryFor([{ retailer: page.retailer, url: page.url, external_id: page.externalId }])?.url ?? null,
    verdict: null, ranges: [], reason: null, checkedAt: page.checkedAt, newStore: false,
  };
}

/**
 * One interactive SearXNG query (`q` already cleaned by `webQuery`): takes one of the user's daily share and one of
 * SearXNG's daily budget, waits for one of the two app slots, and refunds both when the search fails.
 * @returns The hits, or a user-facing `trouble` note (budget, busy, engines, down).
 * @throws HttpError 429 over the user's daily share; the request's abort.
 */
export async function searxngHits(q: string, userId: string, signal: AbortSignal): Promise<{ hits: SearchHit[] } | { trouble: string }> {
  const cfg = await searchConfig();
  takeUserDay(userId, cfg.searxngDailyBudget);
  if (!(await takeQuery('searxng', cfg.searxngDailyBudget))) {
    untakeUserDay(userId);
    return { trouble: TROUBLE.budget };
  }
  try {
    return { hits: await withSearxngSlot(() => webDeps.source().search(q, signal), signal) };
  } catch (err) {
    await untakeQuery('searxng');
    untakeUserDay(userId);
    if (signal.aborted) throw err;
    if (err instanceof SlotTimeout) return { trouble: TROUBLE.busy };
    console.warn(`web search: ${err instanceof SearchUnavailable ? 'engines unavailable' : 'request failed'}`);
    return { trouble: err instanceof SearchUnavailable ? TROUBLE.engines : TROUBLE.down };
  }
}

/**
 * v0.21 web product search: the user's own text (never anyone else's data) → SearXNG → product-page filter
 * (`filterProductHits`) → up to 6 page checks (`checkProductUrl`: robots, host spacing; 3 at a time) skipping Amazon pages we
 * don't read (v0.22) and stores known to wall us. Verified pages become cards with our own price and image; the rest stay search-result text.
 * Counts one query against SearXNG's daily budget (`search_usage`, shared with the background fallback, which stops at
 * 80 %); a failed search is refunded. Per user: the route's `expensive` tier plus a daily share (`userDayLimit`).
 * Verified pages whose JSON-LD offer points at another store (editorial/affiliate pages) are dropped.
 * Worst case ≈ 10 s slot wait + 10 s search + 25 s checks + 8 s images (the UI says "up to a minute").
 * @throws HttpError 404 when web search is off or not configured, 429 over the user's daily share.
 */
export async function webSearch(rawQ: string, userId: string, signal: AbortSignal = new AbortController().signal): Promise<WebSearchResult> {
  if (!(await webSearchOn())) throw new HttpError('not_found');
  const q = webQuery(rawQ);
  if (q.length < 2) return { verified: [], unverified: [], trouble: null };
  const r = await searxngHits(q, userId, signal);
  if ('trouble' in r) return { verified: [], unverified: [], trouble: r.trouble };
  const hits = r.hits;

  const cands = filterProductHits(hits);
  const blocked = await blockedStores(cands.map((c) => c.retailer), userId);
  // the filter keeps Amazon only with an ASIN; v0.22 reads those on a read store, never any other
  const amazon = (c: WebCandidate) => amazonAsin(c.url) !== null && amazonProductUrl(c.url) === null;
  const toCheck = cands.filter((c) => !amazon(c) && !blocked.has(c.retailer)).slice(0, WEB_LIMITS.checks);
  const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(WEB_LIMITS.checkWallMs)]);
  const results = new Map<string, CheckedPage | WebMiss>();
  await pool(toCheck, WEB_LIMITS.checkConcurrency, async (c) => {
    try {
      results.set(c.key, await webDeps.check(c.url, checkSignal));
    } catch (err) {
      if (signal.aborted) throw err;
      results.set(c.key, missOf(err));
    }
  });

  const verified: AiCard[] = [];
  const unverified: WebHit[] = [];
  const seenPages = new Set<string>();
  for (const c of cands) {
    const r = results.get(c.key);
    if (r && typeof r === 'object') {
      // the page's own offer sells elsewhere: an editorial/affiliate page, not a store (review L2)
      if (r.offerRetailer && r.offerRetailer !== r.retailer) continue;
      if (seenPages.has(r.url)) continue;
      seenPages.add(r.url);
      verified.push(pageCard(r));
      continue;
    }
    const why: WebMiss = amazon(c) ? 'amazon' : blocked.has(c.retailer) ? 'blocked' : (r ?? 'unchecked');
    unverified.push({ url: c.url, title: cleanText(c.title, TITLE_MAX) ?? c.retailer, retailer: c.retailer, camelUrl: camelUrlFor(c.url), why });
  }
  const imageSignal = AbortSignal.any([signal, AbortSignal.timeout(WEB_LIMITS.imageMs)]);
  await Promise.all(verified.map(async (card, i) => {
    const page = [...results.values()].find((p): p is CheckedPage => typeof p === 'object' && p.url === card.storeUrl);
    verified[i]!.imageId = await storePageImage(page?.imageUrl ?? null, imageSignal);
  }));
  const known = await knownStores(verified.flatMap((c) => (c.retailer ? [c.retailer] : [])), userId);
  for (const c of verified) c.newStore = !known.has(c.retailer ?? '');
  return { verified, unverified, trouble: null };
}
