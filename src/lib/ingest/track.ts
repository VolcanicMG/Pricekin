import 'server-only';
import { isIP } from 'node:net';
import { tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { MAX_LISTINGS_GLOBAL, MAX_TRACKED_PER_USER } from './caps';
import { cleanUrl, retailerOf } from './cleanUrl';
import { createPlaceholderProduct } from './match';

const bad = (m: string) => new HttpError('bad_request', 400, m);

/** C1-4: refuse targets safeFetch would refuse anyway, before any row is written. */
function assertPublicTarget(clean: string): void {
  const u = new URL(clean);
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) throw bad('IP addresses are not allowed');
  if (u.port && u.port !== '80' && u.port !== '443') throw bad('port not allowed');
  if (!host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) throw bad('host not allowed');
}

/**
 * Tracks a retailer URL for a user (R1 cleaning, H12 caps). Never fetches: a new URL gets a
 * placeholder product and a listing with no price points that is due immediately; the worker's
 * first check matches/enriches it (C2-3).
 * @param url Pasted URL; must be http(s).
 * @param userId Tracking user.
 * @returns Ids plus `cleanedAffiliateTag` when an affiliate/tracking param was removed.
 * @throws HttpError bad_request (bad/unsafe URL), conflict (user cap), busy (global cap).
 */
export async function trackUrl(url: string, userId: string): Promise<{ productId: string; listingId: string; cleanedAffiliateTag?: true }> {
  const { url: clean, stripped } = cleanUrl(url);
  assertPublicTarget(clean);
  const retailer = retailerOf(clean);

  const r = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
    const { rows: [known] } = await db.query<{ id: string; product_id: string }>('select id, product_id from listings where retailer = $1 and url = $2', [retailer, clean]);
    if (known) {
      const { rows } = await db.query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [known.id, userId]);
      if (!rows.length) {
        await checkUserCap(db, userId);
        await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [known.id, userId]);
      }
      return { productId: known.product_id, listingId: known.id };
    }
    const { rows: [g] } = await db.query<{ n: string }>('select count(*) n from listings');
    if (Number(g!.n) >= MAX_LISTINGS_GLOBAL) throw new HttpError('busy', 503, 'tracking capacity reached');
    await checkUserCap(db, userId);
    const productId = await createPlaceholderProduct(db, clean);
    // C1-2: had_affiliate_tag is set only at creation
    const { rows: [l] } = await db.query<{ id: string }>(
      `insert into listings (product_id, retailer, url, had_affiliate_tag, status, next_check_at, created_by)
       values ($1, $2, $3, $4, 'ok', now(), $5) returning id`,
      [productId, retailer, clean, stripped, userId],
    );
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, userId]);
    return { productId, listingId: l!.id };
  });
  return stripped ? { ...r, cleanedAffiliateTag: true } : r;
}

type Client = Parameters<Parameters<typeof tx>[0]>[0];

async function checkUserCap(db: Client, userId: string): Promise<void> {
  const { rows: [c] } = await db.query<{ n: string }>('select count(*) n from listing_trackers where user_id = $1', [userId]);
  if (Number(c!.n) >= MAX_TRACKED_PER_USER) throw new HttpError('conflict', 409, `tracking limit of ${MAX_TRACKED_PER_USER} reached`);
}
