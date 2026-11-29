import 'server-only';
import { tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { CHECK_INTERVAL_MS, ERROR_BACKOFF_BASE_MS, EXTRACT_TIMEOUT_MS, MAX_LISTINGS_GLOBAL, MAX_TRACKED_PER_USER } from './caps';
import { cleanUrl, retailerOf } from './cleanUrl';
import { ingestDeps } from './deps';
import { BlockedError, GoneError } from './errors';
import { createPlaceholderProduct, enqueueImage, findOrCreateProduct } from './match';
import type { Extracted } from './adapters/types';

const jitter = (ms: number) => Math.round(ms * (0.8 + Math.random() * 0.4));

/**
 * Tracks a retailer URL for a user (R1 cleaning, H12 caps). Reuses an existing (retailer, url)
 * listing, else extracts synchronously; if the first fetch fails a placeholder product + `error`
 * listing is created and the worker re-matches on first success.
 * @param url Pasted URL; must be http(s).
 * @param userId Tracking user.
 * @returns Ids plus `cleanedAffiliateTag` when an affiliate/tracking param was removed.
 * @throws HttpError bad_request (bad/unsupported URL), conflict (user cap), busy (global cap).
 */
export async function trackUrl(url: string, userId: string): Promise<{ productId: string; listingId: string; cleanedAffiliateTag?: true }> {
  const { url: clean, stripped } = cleanUrl(url);
  const retailer = retailerOf(clean);
  const flag = stripped ? ({ cleanedAffiliateTag: true } as const) : {};

  const known = await tx((db) => lookup(db, retailer, clean));
  if (known) {
    const r = await tx(async (db) => {
      await lockUser(db, userId);
      return finish(db, userId, known.id, known.product_id, stripped);
    });
    return { ...r, ...flag };
  }

  let ex: Extracted | null = null;
  let failure: 'error' | 'blocked' = 'error';
  try {
    ex = await ingestDeps.extract(new URL(clean), AbortSignal.timeout(EXTRACT_TIMEOUT_MS));
  } catch (err) {
    if (err instanceof GoneError) throw new HttpError('bad_request', 400, 'that page is gone or unsupported');
    if (err instanceof BlockedError) failure = 'blocked';
  }

  const r = await tx(async (db) => {
    await lockUser(db, userId);
    // another request may have created it while we fetched
    const raced = await lookup(db, retailer, clean);
    if (raced) return finish(db, userId, raced.id, raced.product_id, stripped);
    const byExt = ex?.externalId ? (await db.query<{ id: string; product_id: string }>('select id, product_id from listings where retailer = $1 and external_id = $2', [retailer, ex.externalId])).rows[0] : undefined;
    if (byExt) return finish(db, userId, byExt.id, byExt.product_id, stripped);

    const { rows: [g] } = await db.query<{ n: string }>('select count(*) n from listings');
    if (Number(g!.n) >= MAX_LISTINGS_GLOBAL) throw new HttpError('busy', 503, 'tracking capacity reached');
    await checkUserCap(db, userId);

    const productId = ex ? await findOrCreateProduct(db, retailer, ex) : await createPlaceholderProduct(db, clean);
    const next = ex ? CHECK_INTERVAL_MS : ERROR_BACKOFF_BASE_MS;
    const { rows: [l] } = await db.query<{ id: string }>(
      `insert into listings (product_id, retailer, url, external_id, had_affiliate_tag, status, fail_count, last_checked_at, next_check_at, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(secs => $9::float8), $10)
       returning id`,
      [productId, retailer, clean, ex?.externalId ?? null, stripped, ex ? 'ok' : failure, ex ? 0 : 1, ex ? new Date() : null, jitter(next) / 1000, userId],
    );
    if (ex) {
      await db.query('insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents) values ($1, now(), $2, $3, $4)', [l!.id, ex.priceCents, ex.inStock, ex.listPriceCents]);
      await enqueueImage(db, productId, ex.imageUrl);
    }
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, userId]);
    return { productId, listingId: l!.id };
  });
  return { ...r, ...flag };
}

type Client = Parameters<Parameters<typeof tx>[0]>[0];

async function lookup(db: Client, retailer: string, url: string) {
  return (await db.query<{ id: string; product_id: string }>('select id, product_id from listings where retailer = $1 and url = $2', [retailer, url])).rows[0] ?? null;
}

/** Serializes one user's tracking so the cap can't be raced. */
async function lockUser(db: Client, userId: string): Promise<void> {
  await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
}

async function checkUserCap(db: Client, userId: string): Promise<void> {
  const { rows: [c] } = await db.query<{ n: string }>('select count(*) n from listing_trackers where user_id = $1', [userId]);
  if (Number(c!.n) >= MAX_TRACKED_PER_USER) throw new HttpError('conflict', 409, `tracking limit of ${MAX_TRACKED_PER_USER} reached`);
}

/** Adds the tracker row (cap-checked unless already tracked) to an existing listing. */
async function finish(db: Client, userId: string, listingId: string, productId: string, stripped: boolean) {
  const { rows } = await db.query('select 1 from listing_trackers where listing_id = $1 and user_id = $2', [listingId, userId]);
  if (!rows.length) {
    await checkUserCap(db, userId);
    await db.query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [listingId, userId]);
  }
  if (stripped) await db.query('update listings set had_affiliate_tag = true where id = $1 and not had_affiliate_tag', [listingId]);
  return { productId, listingId };
}
