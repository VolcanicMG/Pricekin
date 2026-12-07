import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { hmac } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { FailReason, LinkPreview, ListingStatus } from '@/lib/types';
import { MAX_NEW_LISTINGS_PER_USER_DAY } from './caps';
import { amazonAsin, amazonProductUrl, cleanUrl, isAmazonHost, retailerOf, storeNameOf } from './cleanUrl';
import { createPlaceholderProduct } from './match';
import { assertPublicTarget, lookup } from './track';

/** Worker job that checks one listing now for a preview (catalog). */
export const PREVIEW_JOB = 'catalog.preview';
/** A preview ticket is good for this long; the client gives up well before. */
const TICKET_TTL_MS = 2 * 60_000;

const mac = (userId: string, listingId: string, since: number) => hmac(`preview|${userId}|${listingId}|${since}`).toString('base64url');

/**
 * v0.30 `POST /api/listings/preview {url}`: asks the worker to read a pasted link now so the item form can fill in.
 * Same cleaning and target checks as `trackUrl` and the same listing (the saved item's tracking joins it), but no
 * tracker: a new URL gets a placeholder product and an untracked listing (C1-2: `had_affiliate_tag` set here, at creation), counted against the daily new-listing cap.
 * Every preview queues a fresh check, even of a listing that already has data, so the answer's timing never says
 * whether someone else already tracks the page (A7). An Amazon link Pricekin doesn't read answers at once.
 * @returns A ticket for `readPreview`, bound to this user and listing (HMAC, 2 min).
 * @throws HttpError bad_request (bad/unsafe/redirector URL), conflict (daily new-listing cap).
 */
export async function requestPreview(url: string, userId: string): Promise<{ ticket: string; store: string | null }> {
  const { url: clean, stripped } = cleanUrl(url);
  assertPublicTarget(clean);
  const retailer = retailerOf(clean);
  const asin = amazonAsin(clean);
  const unread = isAmazonHost(new URL(clean).hostname) && !amazonProductUrl(clean);
  const r = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('track:' || $1::text, 0))", [userId]);
    let l = await lookup(db, retailer, clean, asin);
    if (!l) {
      const { rows: [d] } = await db.query<{ n: string }>("select count(*) n from listings where created_by = $1 and created_at >= now() - interval '1 day'", [userId]);
      if (Number(d!.n) >= MAX_NEW_LISTINGS_PER_USER_DAY) throw new HttpError('conflict', 409, 'too many new links today');
      const productId = await createPlaceholderProduct(db, clean);
      const { rows: [ins] } = await db.query<{ id: string }>(
        `insert into listings (product_id, retailer, url, had_affiliate_tag, status, next_check_at, created_by, external_id, fail_reason)
         values ($1, $2, $3, $7, $5, case when $5 = 'ok' then now() else 'infinity'::timestamptz end, $4, $6, case when $5 = 'ok' then null else 'amazon' end)
         on conflict do nothing returning id`,
        [productId, retailer, clean, userId, unread ? 'unsupported' : 'ok', asin, stripped],
      );
      if (!ins) await db.query('delete from products where id = $1', [productId]);
      l = ins ? { id: ins.id, product_id: productId } : (await lookup(db, retailer, clean, asin))!;
    }
    const { rows: [t] } = await db.query<{ ms: string }>('select (extract(epoch from clock_timestamp()) * 1000)::bigint::text ms');
    if (!unread) await db.query('insert into jobs (kind, payload) values ($1, $2)', [PREVIEW_JOB, JSON.stringify({ listingId: l.id })]);
    return { listingId: l.id, since: Number(t!.ms) };
  });
  return { ticket: `${r.listingId}.${r.since}.${mac(userId, r.listingId, r.since)}`, store: storeNameOf(clean) };
}

/**
 * v0.30 `GET /api/listings/preview?t=<ticket>`: what the check queued by `requestPreview` found. `pending` until the
 * listing has been checked after the ticket was issued; `failed` with the listing's reason when the page couldn't be
 * read (or Pricekin doesn't read it). Data only: plain text and our own image id (S2/S3).
 * @throws HttpError not_found for a bad, foreign or expired ticket.
 */
export async function readPreview(ticket: string, userId: string): Promise<LinkPreview> {
  const [listingId, sinceRaw, sig] = ticket.split('.');
  const since = Number(sinceRaw);
  const want = listingId && Number.isSafeInteger(since) ? Buffer.from(mac(userId, listingId, since)) : null;
  const got = Buffer.from(sig ?? '');
  if (!want || want.length !== got.length || !timingSafeEqual(want, got) || Date.now() - since > TICKET_TTL_MS) throw new HttpError('not_found', 404);
  const [l] = await query<{
    url: string; status: ListingStatus; fail_reason: FailReason | null; checked: boolean; title: string; image_id: string | null;
    category: string | null; cents: number | null; in_stock: boolean | null; image_pending: boolean;
  }>(
    `select l.url, l.status, l.fail_reason, coalesce(l.last_checked_at >= to_timestamp($2::float8 / 1000), false) as checked,
            p.title, p.image_id, p.category, pp.price_cents as cents, pp.in_stock,
            exists (select 1 from jobs j where j.kind = 'catalog.image' and j.payload->>'productId' = p.id::text and j.run_at <> 'infinity') as image_pending
       from listings l join products p on p.id = l.product_id
       left join lateral (select price_cents, in_stock from price_points where listing_id = l.id order by observed_at desc limit 1) pp on true
      where l.id = $1`,
    [listingId, since],
  );
  if (!l) throw new HttpError('not_found', 404);
  const store = storeNameOf(l.url);
  if (l.status === 'unsupported' && l.fail_reason === 'amazon') return { state: 'failed', status: l.status, failReason: l.fail_reason, store };
  if (!l.checked) return { state: 'pending', store };
  if (l.status !== 'ok') return { state: 'failed', status: l.status, failReason: l.fail_reason, store };
  return {
    state: 'ready', store, title: l.title, imageId: l.image_id, imagePending: !l.image_id && l.image_pending,
    category: l.category, priceCents: l.cents, inStock: l.in_stock,
  };
}
