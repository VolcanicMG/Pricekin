import 'server-only';
import { setTimeout as sleep } from 'node:timers/promises';
import { getSecret } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import type { OnPriceChange, PriceChange, SearchSourceName } from '@/lib/types';
import { braveSource } from './braveSource';
import { T } from '@/lib/deals/score';
import { JOB_TIMEOUT_MS, SEARCH_COLD_EVERY_DAYS, SEARCH_HOT_EVERY_DAYS } from './caps';
import { emitPriceChange } from './check';
import { amazonAsin } from './cleanUrl';
import { instanceCurrency } from './currency';
import { safeMessage } from './errors';
import { buildQuery, priceFromHits, SEARCH_FAIL_REASONS, type SearchSource } from './searchMatch';
import { searxngBaseUrl, searxngSource } from './searxngSource';

/** `app_settings` key holding the admin's `SearchConfig`. */
export const SEARCH_SETTINGS_KEY = 'search_fallback';
/** Brave default monthly cap: inside Brave's included $5 (~1,000 queries) credit. */
export const DEFAULT_MONTHLY_CAP = 900;
/** SearXNG default daily budget (no monthly cap: it costs nothing, but upstream engines rate-limit). */
export const DEFAULT_SEARXNG_DAILY = 500;
/** Admin source choice + limits. Off until an admin picks a source (snippets rarely carry prices: README live check). */
export type SearchConfig = { source: SearchSourceName; monthlyCap: number; searxngDailyBudget: number };
type Live = Exclude<SearchSourceName, 'off'>;
type Source = SearchSource & { health?: (signal: AbortSignal) => Promise<void> };

/** Per-source pacing: Brave ~1 query/s; SearXNG ≥8 s apart so upstream engines don't rate-limit it. */
const SPACING_MS: Record<Live, number> = { brave: 1100, searxng: 8000 };
/** Days between searches of one listing: high priority daily; the rest every 4 days on Brave (hard cap), daily on SearXNG while the budget allows. */
export const HOT_EVERY_DAYS = SEARCH_HOT_EVERY_DAYS;
export const COLD_EVERY_DAYS: Record<Live, number> = SEARCH_COLD_EVERY_DAYS;
/** Listings looked up per run, at most (runs are every 5 minutes, each inside the job time box). */
const MAX_PER_RUN = 30;
const MARGIN_MS = 15_000;

/** Statuses (and `error` reasons) whose page check can't give us a price: bot wall, no product, connection trouble. Tracked listings only. */
const ELIGIBLE = `(l.status in ('blocked', 'unsupported') or (l.status = 'error' and l.fail_reason in (${SEARCH_FAIL_REASONS.map((r) => `'${r}'`).join(', ')})
    -- a recent page price still stands (stats use it): no search needed yet (review M2)
    and not exists (select 1 from price_points x where x.listing_id = l.id and x.source = 'page'
                     and x.observed_at >= now() - interval '${T.staleErrorDays} days')))
  and exists (select 1 from listing_trackers t where t.listing_id = l.id)`;
/**
 * High priority (searched daily): the own listing of an active wishlist item whose occasion is within 30 days, a product
 * someone watches with a target price (saved-search watches carry their max price as the target), or a search price
 * that changed in the last 7 days. Scheduling only: nothing here reaches a viewer (A1/A7). Needs alias `l`.
 */
const HOT = `(exists (select 1 from items i join occasions o on o.id = i.occasion_id
                 where i.product_id = l.product_id and i.url = l.url and i.status = 'active'
                   and o.on_date between (now() at time zone 'UTC')::date and (now() at time zone 'UTC')::date + 30)
           or exists (select 1 from watches w where w.product_id = l.product_id and w.target_price_cents is not null)
           or coalesce(l.search_changed_at >= now() - interval '7 days', false))`;
/** When a listing is next due (`-infinity` = never searched). `coldDays` is a constant from COLD_EVERY_DAYS. */
const nextDue = (coldDays: number) =>
  `coalesce(l.search_checked_at + make_interval(days => case when ${HOT} then ${HOT_EVERY_DAYS} else ${Math.trunc(coldDays)} end), '-infinity'::timestamptz)`;
const TODAY = "(now() at time zone 'UTC')::date";

/**
 * Even spread of a monthly cap: today's allowance is the cap left before today divided by the days left in the UTC
 * month (today included), rounded up. Unspent allowance rolls into later days automatically.
 * @param usedBeforeToday Queries sent this month before today (UTC).
 */
export function dailyBudget(cap: number, usedBeforeToday: number, now: Date = new Date()): number {
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const daysLeft = daysInMonth - now.getUTCDate() + 1;
  return Math.ceil(Math.max(0, cap - usedBeforeToday) / daysLeft);
}

/** The admin's choice and limits (defaults: off, 900/month for Brave, 500/day for SearXNG). */
export async function searchConfig(): Promise<SearchConfig> {
  const [r] = await query<{ value: Partial<Record<keyof SearchConfig, unknown>> | null }>('select value from app_settings where key = $1', [SEARCH_SETTINGS_KEY]);
  const v = r?.value ?? {};
  const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 ? x : d);
  const source = v.source === 'brave' || v.source === 'searxng' ? v.source : 'off';
  return { source, monthlyCap: n(v.monthlyCap, DEFAULT_MONTHLY_CAP), searxngDailyBudget: n(v.searxngDailyBudget, DEFAULT_SEARXNG_DAILY) };
}

/**
 * True when the fallback can produce prices right now (review L10): SearXNG chosen and its last health check (worker,
 * every 5 min) succeeded within the hour with no newer error, or Brave chosen with a stored key. Reads no secret value.
 */
export async function searchFallbackOn(): Promise<boolean> {
  const { source } = await searchConfig();
  if (source === 'brave') return (await query("select 1 from app_secrets where name = 'brave_key'")).length > 0;
  if (source !== 'searxng') return false;
  return (await query(
    "select 1 from search_health where source = 'searxng' and ok_at > now() - interval '1 hour' and (error_at is null or ok_at > error_at)",
  )).length > 0;
}

/** This UTC month's queries for one source: before today and today. */
export async function searchUsage(source: string): Promise<{ before: number; today: number }> {
  const [u] = await query<{ before: number; today: number }>(
    `select coalesce(sum(queries) filter (where day < ${TODAY}), 0)::int as before, coalesce(sum(queries) filter (where day = ${TODAY}), 0)::int as today
       from search_usage where source = $1 and day >= date_trunc('month', now() at time zone 'UTC')::date`,
    [source],
  );
  return u!;
}

/** Today's allowance for the chosen source: Brave spreads its monthly cap evenly; SearXNG has a flat daily budget. */
export function budgetFor(cfg: SearchConfig, u: { before: number }, now?: Date): number {
  if (cfg.source === 'brave') return dailyBudget(cfg.monthlyCap, u.before, now);
  return cfg.source === 'searxng' ? cfg.searxngDailyBudget : 0;
}

/** v0.21: interactive web search has priority; the background fallback stops at this share of SearXNG's daily budget. */
export const BACKGROUND_SHARE = 0.8;

/** The background fallback's own allowance today: Brave's full share; SearXNG's minus the interactive reserve. */
export function backgroundBudget(cfg: SearchConfig, u: { before: number }, now?: Date): number {
  const b = budgetFor(cfg, u, now);
  return cfg.source === 'searxng' ? Math.floor(b * BACKGROUND_SHARE) : b;
}

/** Counts one query for today if today's budget allows (checked and counted in one statement). */
export async function takeQuery(source: string, budget: number): Promise<boolean> {
  if (budget <= 0) return false;
  return (await query(
    `insert into search_usage (day, source, queries) values (${TODAY}, $1, 1)
     on conflict (day, source) do update set queries = search_usage.queries + 1 where search_usage.queries < $2 returning 1`,
    [source, budget],
  )).length > 0;
}

/**
 * Records the source's last success or (generic, capped) error for Admin's health line, plus SearXNG's target host as
 * the worker sees it (a URL can't carry credentials, so no token).
 */
async function recordHealth(source: string, err?: unknown): Promise<void> {
  const target = source === 'searxng' ? new URL(searxngBaseUrl()).host : null;
  if (err === undefined) {
    await query(
      'insert into search_health (source, ok_at, target) values ($1, now(), $2) on conflict (source) do update set ok_at = now(), target = $2',
      [source, target],
    );
  } else {
    await query(
      'insert into search_health (source, error, error_at, target) values ($1, $2, now(), $3) on conflict (source) do update set error = $2, error_at = now(), target = $3',
      [source, safeMessage(err, 120), target],
    );
  }
}

/** Gives back one counted query (a search that never produced an answer). */
export async function untakeQuery(source: string): Promise<void> {
  await query(`update search_usage set queries = greatest(queries - 1, 0) where day = ${TODAY} and source = $1`, [source]);
}

/**
 * The chosen source, or null (no request is ever made without one). Brave needs its stored key; SearXNG's target is the
 * operator's `SEARXNG_URL` (never an admin-entered URL: SSRF).
 */
async function sourceFor(source: Live): Promise<Source | null> {
  if (source === 'searxng') return searxngSource();
  const key = await getSecret('brave_key');
  return key ? braveSource(key) : null;
}

/** Seams for tests: the source lookup and the pause between queries. */
export const searchDeps: { source: (source: Live) => Promise<Source | null>; sleep: (ms: number, signal: AbortSignal) => Promise<unknown> } = {
  source: sourceFor,
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};

type Due = { id: string; url: string; retailer: string; external_id: string | null; product_id: string; title: string; prev_checked: Date | null };

/**
 * Claims the next due listing (high priority first, then the oldest last search, never-searched first) and stamps it,
 * so a crash can't hot-loop.
 */
async function claimOne(coldDays: number): Promise<Due | null> {
  return tx(async (db) => {
    const { rows: [row] } = await db.query<Due>(
      `select l.id, l.url, l.retailer, l.external_id, l.product_id, p.title, l.search_checked_at as prev_checked
         from listings l join products p on p.id = l.product_id
        where ${ELIGIBLE} and ${nextDue(coldDays)} <= now()
        order by ${HOT} desc, l.search_checked_at nulls first, l.id limit 1 for update of l skip locked`,
    );
    if (row) await db.query('update listings set search_checked_at = now() where id = $1', [row.id]);
    return row ?? null;
  });
}

/** v0.20 admin schedule view: listings covered, how many are high priority / due, today's usage and the next search. */
export async function searchSchedule(cfg: SearchConfig): Promise<{ covered: number; hot: number; due: number; usedToday: number; budgetToday: number; nextSearchAt: string | null }> {
  const cold = COLD_EVERY_DAYS[cfg.source === 'off' ? 'searxng' : cfg.source];
  const [c] = await query<{ covered: number; hot: number; due: number; next_due: Date | null; job_at: Date | null; tomorrow: Date }>(
    `select count(*)::int as covered, count(*) filter (where ${HOT})::int as hot, count(*) filter (where ${nextDue(cold)} <= now())::int as due,
            min(greatest(${nextDue(cold)}, now())) as next_due,
            (select run_at from jobs where kind = 'catalog.search_prices' order by run_at limit 1) as job_at,
            ((${TODAY} + 1)::timestamp at time zone 'UTC') as tomorrow
       from listings l where ${ELIGIBLE}`,
  );
  const u = await searchUsage(cfg.source);
  const budgetToday = budgetFor(cfg, u);
  let next = cfg.source === 'off' ? null : c!.next_due;
  if (next && u.today >= backgroundBudget(cfg, u)) {
    // today's share is spent: wait for tomorrow's (Brave: none once the month's cap is used up, until the 1st)
    const tomorrow = c!.tomorrow;
    const more = cfg.source === 'brave' ? dailyBudget(cfg.monthlyCap, u.before + u.today, tomorrow) > 0 || tomorrow.getUTCDate() === 1 : backgroundBudget(cfg, u) > 0;
    next = more ? new Date(Math.max(next.getTime(), tomorrow.getTime())) : null;
  }
  // never sooner than the queued run
  if (next && c!.job_at && c!.job_at > next) next = c!.job_at;
  return { covered: c!.covered, hot: c!.hot, due: c!.due, usedToday: u.today, budgetToday, nextSearchAt: next?.toISOString() ?? null };
}

/** Stores a search price as a `source = 'search'` point; never touches the listing's status. The change to notify, if any. */
async function writePoint(l: Due, cents: number, inStock: boolean): Promise<PriceChange | null> {
  return tx(async (db) => {
    await db.query('select 1 from listings where id = $1 for update', [l.id]);
    const { rows: [prev] } = await db.query<{ price_cents: number; in_stock: boolean; fresh_page: boolean }>(
      `select price_cents, in_stock, source = 'page' and observed_at >= now() - make_interval(days => $2) as fresh_page
         from price_points where listing_id = $1 order by observed_at desc limit 1`, [l.id, T.staleErrorDays],
    );
    const { rows: [pt] } = await db.query<{ observed_at: Date }>(
      `insert into price_points (listing_id, observed_at, price_cents, in_stock, source) values ($1, now(), $2, $3, 'search')
       on conflict do nothing returning observed_at`,
      [l.id, cents, inStock],
    );
    if (!pt || (prev && prev.price_cents === cents && prev.in_stock === inStock)) return null;
    // page → search on a still-fresh page price is a source switch, not a price change (review M2)
    if (prev?.fresh_page) return null;
    // a moving price keeps the listing on the daily schedule for a week
    if (prev && prev.price_cents !== cents) await db.query('update listings set search_changed_at = now() where id = $1', [l.id]);
    return { productId: l.product_id, productIds: [l.product_id], listingId: l.id, retailer: l.retailer, previousCents: prev?.price_cents ?? null, cents, inStock, observedAt: pt.observed_at };
  });
}

/**
 * Search fallback for one listing: `site:<retailer> "<title>"` → the result whose URL is this listing's own product
 * page (`sameProduct`) → its price. No match, no price. Never fetches the store page (Amazon included).
 * @returns 'priced' | 'no_match'.
 */
export async function searchListing(l: Due, source: SearchSource, currency: string, signal: AbortSignal, notify?: OnPriceChange): Promise<'priced' | 'no_match'> {
  const q = buildQuery(l.retailer, l.title, l.external_id ?? amazonAsin(l.url));
  if (!q) return 'no_match';
  const hit = priceFromHits(l.url, await source.search(q, signal), currency);
  if (!hit) return 'no_match';
  const change = await writePoint(l, hit.cents, hit.inStock);
  if (change) await emitPriceChange(change, notify);
  return 'priced';
}

/**
 * `catalog.search_prices` (RECURRING every 5 min): with a source configured, searches due listings one at a time, high
 * priority first (`HOT`, daily; the rest per COLD_EVERY_DAYS), spaced per source, until today's budget (Brave: the
 * monthly cap spread evenly; SearXNG: a flat daily budget) is spent; the rest waits for a later run. SearXNG gets a
 * `/healthz` probe each run for Admin. Off, or Brave without a key: no claim, no request.
 */
export async function runSearchPrices(signal: AbortSignal, opts: { notify?: OnPriceChange; timeBoxMs?: number; now?: Date } = {}): Promise<void> {
  const cfg = await searchConfig();
  if (cfg.source === 'off') return;
  const live = cfg.source;
  const source = await searchDeps.source(live);
  if (!source) return;
  const stopAt = Date.now() + (opts.timeBoxMs ?? JOB_TIMEOUT_MS) - MARGIN_MS;
  if (source.health) {
    try {
      await source.health(signal);
      await recordHealth(live);
    } catch (err) {
      if (signal.aborted) throw err;
      await recordHealth(live, err);
      return;
    }
  }
  const [currency, u] = [await instanceCurrency(), await searchUsage(live)];
  // SearXNG: stop at 80 % of the day so interactive web search keeps the rest (v0.21)
  const budget = backgroundBudget(cfg, u, opts.now);
  let sent = 0;
  for (let i = 0; i < MAX_PER_RUN && u.today + sent < budget && !signal.aborted && Date.now() < stopAt; i++) {
    const l = await claimOne(COLD_EVERY_DAYS[live]);
    if (!l) return;
    if (!(await takeQuery(live, budget))) {
      // over today's budget after all: give the listing its place back
      await query('update listings set search_checked_at = $2 where id = $1', [l.id, l.prev_checked]);
      return;
    }
    if (sent++) await searchDeps.sleep(SPACING_MS[live], signal);
    try {
      await searchListing(l, source, currency, signal, opts.notify);
      await recordHealth(live);
    } catch (err) {
      // no answer: the listing keeps its turn, the query isn't charged, and the run stops (review M1)
      await query('update listings set search_checked_at = $2 where id = $1', [l.id, l.prev_checked]);
      await untakeQuery(live);
      if (signal.aborted) throw err;
      await recordHealth(live, err);
      console.error(JSON.stringify({ msg: 'search price lookup failed', source: source.name, listingId: l.id, retailer: l.retailer, error: safeMessage(err, 200) }));
      return;
    }
  }
}
