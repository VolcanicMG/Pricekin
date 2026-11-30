import 'server-only';
import { isIP } from 'node:net';
import { tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { assertSafeTarget } from '@/lib/net/safeFetch';
import { MAX_LISTINGS_GLOBAL, MAX_NEW_LISTINGS_PER_USER_DAY, MAX_TRACKED_PER_USER } from './caps';
import { cleanUrl, isRedirectLink, retailerOf } from './cleanUrl';
import { createPlaceholderProduct } from './match';

const bad = (m: string) => new HttpError('bad_request', 400, m);

/** C1-4: refuse targets safeFetch would refuse anyway, before any row is written. */
function assertPublicTarget(clean: string): void {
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
  if (isRedirectLink(clean)) throw bad("redirect/short links aren't supported; paste the store's own link");
}

/**
 * Tracks a retailer URL for a user (R1 cleaning, H12 caps). Never fetches: a new URL gets a
 * placeholder product and a listing with no price points that is due immediately; the worker's
 * first check matches/enriches it (C2-3).
 * @param url Pasted URL; must be http(s).
 * @param userId Tracking user.
 * @returns Ids, `created` (true only when this call added the user's tracker, DB-decided), plus `cleanedAffiliateTag` when an affiliate/tracking param was removed.
 * @throws HttpError bad_request (bad/unsafe URL, shortener/redirector link), conflict (user cap), busy (global cap).
 */
export async function trackUrl(url: string, userId: string): Promise<{ productId: string; listingId: string; cleanedAffiliateTag?: true; created: boolean }> {
  const { url: clean, stripped } = cleanUrl(url);
  assertPublicTarget(clean);
  const retailer = retailerOf(clean);

  const r = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
    const known = await lookup(db, retailer, clean);
    if (known) return addTracker(db, userId, known);
    // serialize the global check so concurrent tracks can't overshoot
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:global', 0))");
    const { rows: [g] } = await db.query<{ n: string }>('select count(*) n from listings l where exists (select 1 from listing_trackers t where t.listing_id = l.id)');
    if (Number(g!.n) >= MAX_LISTINGS_GLOBAL) throw new HttpError('busy', 503, 'tracking capacity reached');
    await checkUserCap(db, userId);
    const { rows: [d] } = await db.query<{ n: string }>("select count(*) n from listings where created_by = $1 and created_at >= now() - interval '1 day'", [userId]);
    if (Number(d!.n) >= MAX_NEW_LISTINGS_PER_USER_DAY) throw new HttpError('conflict', 409, 'too many new listings today');
    const productId = await createPlaceholderProduct(db, clean);
    // C1-2: had_affiliate_tag is set only at creation
    const { rows: [l] } = await db.query<{ id: string }>(
      `insert into listings (product_id, retailer, url, had_affiliate_tag, status, next_check_at, created_by)
       values ($1, $2, $3, $4, 'ok', now(), $5) on conflict (retailer, url) do nothing returning id`,
      [productId, retailer, clean, stripped, userId],
    );
    if (!l) {
      // lost a race for the same URL: drop our unreferenced placeholder and join the winner's listing
      await db.query('delete from products where id = $1', [productId]);
      return addTracker(db, userId, (await lookup(db, retailer, clean))!);
    }
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l.id, userId]);
    return { productId, listingId: l.id, created: true };
  });
  return stripped ? { ...r, cleanedAffiliateTag: true } : r;
}

type Client = Parameters<Parameters<typeof tx>[0]>[0];

async function lookup(db: Client, retailer: string, url: string) {
  return (await db.query<{ id: string; product_id: string }>('select id, product_id from listings where retailer = $1 and url = $2', [retailer, url])).rows[0] ?? null;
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
  if (Number(c!.n) >= MAX_TRACKED_PER_USER) throw new HttpError('conflict', 409, `tracking limit of ${MAX_TRACKED_PER_USER} reached`);
}
