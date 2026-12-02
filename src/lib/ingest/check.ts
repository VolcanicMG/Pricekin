import 'server-only';
import { pool, query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { OnPriceChange, PriceChange } from '@/lib/types';
import {
  AMAZON_CHECK_INTERVAL_MS, BLOCKED_AFTER, CHECK_INTERVAL_MS, ERROR_BACKOFF_BASE_MS, ERROR_BACKOFF_MAX_MS, EXTRACT_TIMEOUT_MS, UNSUPPORTED_AFTER,
} from './caps';
import { amazonProductUrl, amazonUnread, hasAffiliateParams, isRedirectLink, REDIRECT_LINK_MESSAGE } from './cleanUrl';
import { instanceCurrency } from './currency';
import { ingestDeps } from './deps';
import { BlockedError, failReasonOf, GoneError, PageTooLargeError, RobotCheckError, safeMessage } from './errors';
import type { Extracted } from './adapters/types';
import { attachProduct, enqueueImage, fillIdentifiers, gtinTrusted } from './match';
import { normalizeGtin } from './adapters/util';
import { notifyPriceChange } from './priceChange';

type Row = { id: string; product_id: string; retailer: string; url: string; external_id: string | null; status: string; fail_count: number; too_large_count: number };

/** Next healthy check: the base interval, jittered +-20 %; an Amazon page (v0.22) 12 h, jittered up to +20 % only. */
export function nextInterval(amazon = false): number {
  return Math.round(amazon ? AMAZON_CHECK_INTERVAL_MS * (1 + Math.random() * 0.2) : CHECK_INTERVAL_MS * (0.8 + Math.random() * 0.4));
}

/** v0.22: an Amazon listing Pricekin never fetches (not a `/dp/<ASIN>` page on the read store of the instance currency). */
const unreadableAmazon = async (url: string) => amazonUnread(url, await instanceCurrency());

/** Exponential error backoff with jitter. */
export function backoff(failCount: number): number {
  return Math.round(Math.min(ERROR_BACKOFF_MAX_MS, ERROR_BACKOFF_BASE_MS * 2 ** Math.min(failCount, 10)) * (0.8 + Math.random() * 0.4));
}

/**
 * Checks one listing: extract -> price point -> status/schedule -> `notify` when price or stock
 * changed. 403/429 count toward `blocked`; 404/410 -> `gone`; other failures back off. A page that
 * redirected onto a shortener/redirector or an affiliate-tagged URL is `gone` (R1: we never keep a redirector).
 * v0.18: only definite signals park a listing as `unsupported`: an Amazon page we don't read (v0.22: anything but a
 * `/dp/<ASIN>` page on a read store; those are checked at most every 12 h, and a robot check parks them `blocked`) and the product
 * page body over MAX_HTML_BYTES (`PageTooLargeError`) UNSUPPORTED_AFTER times (`too_large_count`, reset on success). A page with no readable product (maybe a bot wall) stays
 * `error`, backing off to at most once a day.
 * Extraction and write failures are recorded (backoff), not thrown; only an abort (worker shutdown) or a
 * failure while recording throws.
 * @param listingId Listing to check.
 * @param signal Worker shutdown signal; combined with the extract time box.
 * @param deps `notify` overrides `notifyPriceChange` (which delegates to wishlist's `onPriceChange`); tests inject it.
 */
export async function checkListing(listingId: string, signal: AbortSignal, deps: { notify?: OnPriceChange } = {}): Promise<void> {
  const [l] = await query<Row>('select id, product_id, retailer, url, external_id, status, fail_count, too_large_count from listings where id = $1', [listingId]);
  if (!l || (l.status !== 'ok' && l.status !== 'error')) return;
  if (await unreadableAmazon(l.url)) {
    await pool.query("update listings set status = 'unsupported', fail_reason = 'amazon', last_checked_at = now(), next_check_at = 'infinity' where id = $1", [l.id]);
    return;
  }

  let ex;
  try {
    ex = await ingestDeps.extract(new URL(l.url), AbortSignal.any([signal, AbortSignal.timeout(EXTRACT_TIMEOUT_MS)]));
  } catch (err) {
    if (signal.aborted) throw err;
    await recordFailure(l, err);
    return;
  }
  // defence in depth (trackUrl refuses these up front); store-domain moves and utm-only redirects stay ok
  if (ex.finalUrl && (isRedirectLink(ex.finalUrl) || hasAffiliateParams(ex.finalUrl))) {
    await recordFailure(l, new GoneError(REDIRECT_LINK_MESSAGE));
    return;
  }

  let change: PriceChange | null;
  try {
    change = await write(l, ex);
  } catch (err) {
    if (signal.aborted) throw err;
    // e.g. an insert the DB refuses: back off like any failure instead of re-running every lease
    await recordFailure(l, err);
    return;
  }
  if (change) await emitPriceChange(change, deps.notify);
}

/**
 * Sends one price change for the target product plus every placeholder merged into it (wishlist may still hold
 * those ids). Notification failures are logged, never thrown. Shared by page checks and the v0.20 search fallback.
 * @param notify Overrides `notifyPriceChange` (tests).
 */
export async function emitPriceChange(change: PriceChange, notify?: OnPriceChange): Promise<void> {
  const merged = await query<{ id: string }>('select id from products where merged_into = $1', [change.productId]);
  try {
    await (notify ?? notifyPriceChange)({ ...change, productIds: [change.productId, ...merged.map((m) => m.id)] });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'onPriceChange failed', listingId: change.listingId, error: safeMessage(err, 300) }));
  }
}

/** Stores a successful extraction (price point, status, schedule, enrichment) in one transaction; the change to notify, if any. */
async function write(l: Row, ex: Extracted): Promise<PriceChange | null> {
  return tx(async (db) => {
    await db.query('select 1 from listings where id = $1 for update', [l.id]);
    const { rows: [prev] } = await db.query<{ price_cents: number; in_stock: boolean; paged: boolean }>(
      `select price_cents, in_stock, exists (select 1 from price_points where listing_id = $1 and source = 'page') paged
         from price_points where listing_id = $1 order by observed_at desc limit 1`,
      [l.id],
    );
    const amazon = amazonProductUrl(l.url) !== null;
    let productId = l.product_id;
    let enriched = false;
    // first page price; Amazon listings carry their ASIN from trackUrl and may already hold search prices (v0.22)
    if (amazon ? !prev?.paged : !prev && !l.external_id) ({ id: productId, enriched } = await attachProduct(db, l.id, l.product_id, l.retailer, ex));
    // v0.23: identity hints only from an admin-trusted store's page (a placeholder's first page fills them in attachProduct)
    if (!enriched && await gtinTrusted(db, l.retailer)) await fillIdentifiers(db, productId, ex);
    const { rows: [pt] } = await db.query<{ observed_at: Date }>(
      `insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents)
       values ($1, now(), $2, $3, $4) on conflict do nothing returning observed_at`,
      [l.id, ex.priceCents, ex.inStock, ex.listPriceCents],
    );
    await db.query(
      `update listings set status = 'ok', fail_count = 0, too_large_count = 0, fail_reason = null, last_checked_at = now(),
              next_check_at = now() + make_interval(secs => $2::float8), page_gtin = coalesce($3, page_gtin) where id = $1`,
      [l.id, nextInterval(amazon) / 1000, normalizeGtin(ex.gtin)],
    );
    // C2-5: only a freshly enriched placeholder may set the image, never an existing shared product
    if (enriched) await enqueueImage(db, productId, ex.imageUrl);
    if (!pt || (prev && prev.price_cents === ex.priceCents && prev.in_stock === ex.inStock)) return null;
    return {
      productId, productIds: [productId], listingId: l.id, retailer: l.retailer, previousCents: prev?.price_cents ?? null,
      cents: ex.priceCents, inStock: ex.inStock, observedAt: pt.observed_at,
    } satisfies PriceChange;
  });
}

/** Records a failed extraction: blocked/gone/error transitions and the next check time. */
async function recordFailure(l: Row, err: unknown): Promise<void> {
  const fails = l.fail_count + 1;
  // ponytail: match by name until platform exports UnsafeTargetError; then use instanceof
  if (err instanceof GoneError || (err as Error)?.name === 'UnsafeTargetError') {
    await pool.query("update listings set status = 'gone', fail_count = $2, fail_reason = $3, last_checked_at = now(), next_check_at = 'infinity' where id = $1", [l.id, fails, failReasonOf(err)]);
    console.error(JSON.stringify({ msg: 'listing gone', listingId: l.id, retailer: l.retailer, error: safeMessage(err, 200) }));
    return;
  }
  // only the product page body itself counts (robots.txt and Shopify sub-fetches never throw PageTooLargeError)
  const tooLarge = l.too_large_count + (err instanceof PageTooLargeError ? 1 : 0);
  // a robot check is never retried around (S-rules): blocked at once
  const blocked = err instanceof RobotCheckError || (err instanceof BlockedError && fails >= BLOCKED_AFTER);
  const status = blocked ? 'blocked' : err instanceof PageTooLargeError && tooLarge >= UNSUPPORTED_AFTER ? 'unsupported' : 'error';
  const wait = amazonProductUrl(l.url) ? Math.max(backoff(fails), AMAZON_CHECK_INTERVAL_MS) : backoff(fails);
  await pool.query(
    `update listings set status = $2, fail_count = $3, too_large_count = $5, fail_reason = $6, last_checked_at = now(),
            next_check_at = case when $2 = 'error' then now() + make_interval(secs => $4::float8) else 'infinity'::timestamptz end
      where id = $1`,
    [l.id, status, fails, wait / 1000, tooLarge, failReasonOf(err)],
  );
  console.error(JSON.stringify({ msg: 'listing check failed', listingId: l.id, retailer: l.retailer, kind: (err as Error)?.name, error: safeMessage(err, 200) }));
}

/**
 * v0.18 "Check again" (`POST /api/listings/:id/recheck`): an `unsupported` listing gets one more check, due now.
 * `fail_count` resets (a transient 403/429 can't park it as blocked); `too_large_count` sits one short of
 * UNSUPPORTED_AFTER, so another too-large page parks it again at once and a success makes it `ok`.
 * @param listingId Listing id (a uuid).
 * @param viewer The caller; must track the listing or be an admin.
 * @throws HttpError not_found (no such listing, or not theirs), conflict (not unsupported, or an Amazon page we don't read).
 */
export async function recheckListing(listingId: string, viewer: { userId: string; role: 'admin' | 'member' }): Promise<void> {
  const [l] = await query<{ status: string; url: string; recent: boolean }>(
    `select l.status, l.url, coalesce(l.last_checked_at > now() - make_interval(secs => $4::float8), false) as recent from listings l
      where l.id = $1 and ($3 or exists (select 1 from listing_trackers t where t.listing_id = l.id and t.user_id = $2))`,
    [listingId, viewer.userId, viewer.role === 'admin', AMAZON_CHECK_INTERVAL_MS / 1000],
  );
  if (!l) throw new HttpError('not_found');
  if (await unreadableAmazon(l.url)) throw new HttpError('conflict', 409, 'Pricekin reads only Amazon product pages');
  // v0.22: Amazon at most every 12 h, Check again included
  if (amazonProductUrl(l.url) && l.recent) throw new HttpError('conflict', 409, 'this Amazon page was checked in the last 12 hours');
  const rows = await query(
    `update listings set status = 'error', fail_count = 0, too_large_count = $2, next_check_at = now()
      where id = $1 and status = 'unsupported' returning 1`,
    [listingId, UNSUPPORTED_AFTER - 1],
  );
  if (!rows.length) throw new HttpError('conflict', 409, 'this listing is already being checked');
}
