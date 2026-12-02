import 'server-only';
import { isIP } from 'node:net';
import { tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { assertSafeTarget } from '@/lib/net/safeFetch';
import { AMAZON_CHECK_INTERVAL_MS, CHECK_INTERVAL_MS, MAX_LISTINGS_GLOBAL, MAX_NEW_LISTINGS_PER_USER_DAY, MAX_TRACKED_PER_USER, TRACK_LIMIT_MESSAGE } from './caps';
import { amazonAsin, amazonProductUrl, cleanUrl, isAmazonHost, isRedirectLink, REDIRECT_LINK_MESSAGE, retailerOf } from './cleanUrl';
import { createPlaceholderProduct } from './match';
import { normalizeGtin } from './adapters/util';
import { audit } from '@/lib/audit/audit';

const bad = (m: string) => new HttpError('bad_request', 400, m);

/** C1-4: refuse targets safeFetch would refuse anyway, before any row is written. */
export function assertPublicTarget(clean: string): void {
  const u = new URL(clean);
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) throw bad('IP addresses are not allowed');
  // WHATWG blanks the scheme-default port, so any explicit one (https:80, http:443) is wrong
  if (u.port) throw bad('port not allowed');
  if (!host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) throw bad('host not allowed');
  // everything else safeFetch would refuse, so no row is written for it
  try {
    assertSafeTarget(clean);
  } catch {
    throw bad('URL not allowed');
  }
  // R1: a shortener/redirector could resolve to an affiliate-tagged store URL
  if (isRedirectLink(clean)) throw bad(REDIRECT_LINK_MESSAGE);
}

/**
 * Tracks a retailer URL for a user (R1 cleaning, H12 caps). Never fetches: a new URL gets a
 * placeholder product and a listing with no price points that is due immediately; the worker's
 * first check matches/enriches it (C2-3). An Amazon listing carries its ASIN (same-ASIN pastes join it); one Pricekin
 * doesn't read (v0.22: anything but a `/dp/<ASIN>` page on a read store) is created `unsupported` with no check schedule.
 * @param url Pasted URL; must be http(s).
 * @param userId Tracking user.
 * @returns Ids, `created` (true only when this call added the user's tracker, DB-decided), plus `cleanedAffiliateTag` when an affiliate/tracking param was removed.
 * @throws HttpError bad_request (bad/unsafe URL, shortener/redirector link), track_limit (user cap), conflict (daily new-listing cap), busy (global cap).
 */
export async function trackUrl(url: string, userId: string, target?: TrackTarget): Promise<{ productId: string; listingId: string; cleanedAffiliateTag?: true; created: boolean }> {
  const { url: clean, stripped } = cleanUrl(url);
  assertPublicTarget(clean);
  const retailer = retailerOf(clean);
  const asin = amazonAsin(clean);
  const unread = isAmazonHost(new URL(clean).hostname) && !amazonProductUrl(clean);

  const r = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
    const known = await lookup(db, retailer, clean, asin);
    if (known) return attached(db, userId, onTarget(known, target), target);
    // serialize the global check so concurrent tracks can't overshoot
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:global', 0))");
    const { rows: [g] } = await db.query<{ n: string }>('select count(*) n from listings l where exists (select 1 from listing_trackers t where t.listing_id = l.id)');
    if (Number(g!.n) >= MAX_LISTINGS_GLOBAL) throw new HttpError('busy', 503, 'tracking capacity reached');
    await checkUserCap(db, userId);
    const { rows: [d] } = await db.query<{ n: string }>("select count(*) n from listings where created_by = $1 and created_at >= now() - interval '1 day'", [userId]);
    if (Number(d!.n) >= MAX_NEW_LISTINGS_PER_USER_DAY) throw new HttpError('conflict', 409, 'too many new listings today');
    const productId = target?.productId ?? await createPlaceholderProduct(db, clean);
    // C1-2: had_affiliate_tag is set only at creation
    const { rows: [l] } = await db.query<{ id: string }>(
      `insert into listings (product_id, retailer, url, had_affiliate_tag, status, next_check_at, created_by, external_id, fail_reason)
       values ($1, $2, $3, $4, $6, case when $6 = 'ok' then now() else 'infinity'::timestamptz end, $5, $7, case when $6 = 'ok' then null else 'amazon' end)
       on conflict do nothing returning id`,
      [productId, retailer, clean, stripped, userId, unread ? 'unsupported' : 'ok', asin],
    );
    if (!l) {
      // lost a race for the same URL: drop our unreferenced placeholder (never a target product) and join the winner's listing
      if (!target) await db.query('delete from products where id = $1', [productId]);
      return attached(db, userId, onTarget((await lookup(db, retailer, clean, asin))!, target), target);
    }
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l.id, userId]);
    if (target) {
      // the caller's own fresh page check: priced at once (source 'page'), next check on the normal cadence
      await db.query(
        `insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), $2, $3) on conflict do nothing`,
        [l.id, target.page.priceCents, target.page.inStock],
      );
      // v0.23: private to its creator/trackers unless its store is trusted (publishedListing); page_gtin is for matching only
      await db.query(
        `update listings set origin = 'attach', page_gtin = $3, last_checked_at = now(),
                next_check_at = case when status = 'ok' then now() + make_interval(secs => $2::float8) else next_check_at end where id = $1`,
        [l.id, (amazonProductUrl(clean) !== null ? AMAZON_CHECK_INTERVAL_MS : CHECK_INTERVAL_MS) / 1000, normalizeGtin(target.page.gtin)],
      );
    }
    return attached(db, userId, { id: l.id, product_id: productId }, target, true);
  });
  return stripped ? { ...r, cleanedAffiliateTag: true } : r;
}

type Client = Parameters<Parameters<typeof tx>[0]>[0];

/**
 * v0.23 "Add this store": track onto this existing product (already A7- and identity-checked by the caller) instead of a
 * placeholder. `page` is the caller's fresh check of the URL; `audit` is recorded in the same transaction.
 */
export type TrackTarget = {
  productId: string;
  page: { priceCents: number; inStock: boolean; gtin?: string | null };
  audit: { ipPrefix: string | null; meta: Record<string, unknown> };
};

/** A listing already tracked must be on the target product: products are never merged or moved by an attach. */
function onTarget(l: { id: string; product_id: string }, target: TrackTarget | undefined) {
  if (target && l.product_id !== target.productId) throw new HttpError('conflict', 409, 'This store page is already tracked as a different product.');
  return l;
}

/**
 * Adds the tracker (unless new), then audits a targeted attach. Never fills the product's identifiers: an attached page
 * is untrusted and the product may be shared (v0.23 M1).
 */
async function attached(db: Client, userId: string, l: { id: string; product_id: string }, target: TrackTarget | undefined, isNew = false) {
  const r = isNew ? { productId: l.product_id, listingId: l.id, created: true } : await addTracker(db, userId, l);
  if (target) {
    await audit({ action: 'user.listing_attach', actorId: userId, ipPrefix: target.audit.ipPrefix, target: target.productId, meta: { ...target.audit.meta, listingId: l.id, created: r.created } }, db);
  }
  return r;
}

/** The listing for this URL, or (Amazon) the one already holding its ASIN. */
async function lookup(db: Client, retailer: string, url: string, externalId: string | null) {
  return (await db.query<{ id: string; product_id: string }>(
    'select id, product_id from listings where retailer = $1 and (url = $2 or external_id = $3) order by url = $2 desc limit 1',
    [retailer, url, externalId],
  )).rows[0] ?? null;
}

/** Adds the user's tracker to an existing listing (cap-checked unless already tracking it). */
async function addTracker(db: Client, userId: string, l: { id: string; product_id: string }) {
  const { rows } = await db.query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [l.id, userId]);
  if (!rows.length) {
    await checkUserCap(db, userId);
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l.id, userId]);
  }
  return { productId: l.product_id, listingId: l.id, created: !rows.length };
}

async function checkUserCap(db: Client, userId: string): Promise<void> {
  const { rows: [c] } = await db.query<{ n: string }>('select count(*) n from listing_trackers where user_id = $1', [userId]);
  if (Number(c!.n) >= MAX_TRACKED_PER_USER) throw new HttpError('track_limit', 409, TRACK_LIMIT_MESSAGE);
}
