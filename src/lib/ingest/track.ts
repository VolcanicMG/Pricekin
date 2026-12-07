import 'server-only';
import { isIP } from 'node:net';
import { tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { assertSafeTarget } from '@/lib/net/safeFetch';
import { MAX_LISTINGS_GLOBAL, MAX_NEW_LISTINGS_PER_USER_DAY, MAX_TRACKED_PER_USER, TRACK_LIMIT_MESSAGE } from './caps';
import { amazonAsin, amazonProductUrl, cleanUrl, isAmazonHost, isRedirectLink, REDIRECT_LINK_MESSAGE, retailerOf } from './cleanUrl';
import { createPlaceholderProduct } from './match';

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
 * v0.30 `attachTo` ("Add another store"): a new listing goes on that product, marked `user_attached` (A7 never
 * publishes it by age, and `attachProduct` never lets it rename, merge or picture a product that has other listings);
 * a URL that is already a listing of a different product is a 409, never moved.
 * @param url Pasted URL; must be http(s).
 * @param userId Tracking user.
 * @param attachTo Product (resolved, not merged) the user says this page sells.
 * @returns Ids, `created` (true only when this call added the user's tracker, DB-decided), plus `cleanedAffiliateTag` when an affiliate/tracking param was removed.
 * @throws HttpError bad_request (bad/unsafe URL, shortener/redirector link), track_limit (user cap), conflict (daily new-listing cap), busy (global cap).
 */
export async function trackUrl(url: string, userId: string, attachTo?: string): Promise<{ productId: string; listingId: string; cleanedAffiliateTag?: true; created: boolean }> {
  const { url: clean, stripped } = cleanUrl(url);
  assertPublicTarget(clean);
  const retailer = retailerOf(clean);
  const asin = amazonAsin(clean);
  const unread = isAmazonHost(new URL(clean).hostname) && !amazonProductUrl(clean);

  const r = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
    const known = await lookup(db, retailer, clean, asin);
    if (known && attachTo && known.product_id !== attachTo) {
      // an untracked listing alone on a product nothing else uses (e.g. a v0.30 item-form preview) may move; anything else stays put
      const { rows: [free] } = await db.query(
        `select 1 where not exists (select 1 from listing_trackers where listing_id = $1)
           and not exists (select 1 from listings where product_id = $2 and id <> $1)
           and not exists (select 1 from items where product_id = $2)`,
        [known.id, known.product_id],
      );
      if (!free) throw new HttpError('conflict', 409, 'that link is already in Pricekin as a different product');
      await db.query('update listings set product_id = $2, user_attached = true where id = $1', [known.id, attachTo]);
      known.product_id = attachTo;
    }
    if (known) return addTracker(db, userId, known);
    // serialize the global check so concurrent tracks can't overshoot
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:global', 0))");
    const { rows: [g] } = await db.query<{ n: string }>('select count(*) n from listings l where exists (select 1 from listing_trackers t where t.listing_id = l.id)');
    if (Number(g!.n) >= MAX_LISTINGS_GLOBAL) throw new HttpError('busy', 503, 'tracking capacity reached');
    await checkUserCap(db, userId);
    const { rows: [d] } = await db.query<{ n: string }>("select count(*) n from listings where created_by = $1 and created_at >= now() - interval '1 day'", [userId]);
    if (Number(d!.n) >= MAX_NEW_LISTINGS_PER_USER_DAY) throw new HttpError('conflict', 409, 'too many new listings today');
    const productId = attachTo ?? await createPlaceholderProduct(db, clean);
    // C1-2: had_affiliate_tag is set only at creation
    const { rows: [l] } = await db.query<{ id: string }>(
      `insert into listings (product_id, retailer, url, had_affiliate_tag, status, next_check_at, created_by, external_id, fail_reason, user_attached)
       values ($1, $2, $3, $4, $6, case when $6 = 'ok' then now() else 'infinity'::timestamptz end, $5, $7, case when $6 = 'ok' then null else 'amazon' end, $8)
       on conflict do nothing returning id`,
      [productId, retailer, clean, stripped, userId, unread ? 'unsupported' : 'ok', asin, !!attachTo],
    );
    if (!l) {
      // lost a race for the same URL: drop our unreferenced placeholder and join the winner's listing
      if (!attachTo) await db.query('delete from products where id = $1', [productId]);
      const winner = (await lookup(db, retailer, clean, asin))!;
      if (attachTo && winner.product_id !== attachTo) throw new HttpError('conflict', 409, 'that link is already in Pricekin as a different product');
      return addTracker(db, userId, winner);
    }
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l.id, userId]);
    return { productId, listingId: l.id, created: true };
  });
  return stripped ? { ...r, cleanedAffiliateTag: true } : r;
}

export type Client = Parameters<Parameters<typeof tx>[0]>[0];

/** The listing for this URL, or (Amazon) the one already holding its ASIN. */
export async function lookup(db: Client, retailer: string, url: string, externalId: string | null) {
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
