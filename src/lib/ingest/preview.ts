import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { downloadImage, storeImage } from '@/lib/images/store';
import type { FailReason, LinkPreview } from '@/lib/types';
import { EXTRACT_TIMEOUT_MS, MAX_PREVIEWS_PER_USER_DAY } from './caps';
import { amazonUnread, cleanUrl, hasAffiliateParams, isRedirectLink, REDIRECT_LINK_MESSAGE, storeNameOf } from './cleanUrl';
import { instanceCurrency } from './currency';
import { failReasonOf, GoneError } from './errors';
import { assertPublicTarget } from './track';

/** Worker job that reads one pasted page for a preview (catalog). */
export const PREVIEW_JOB = 'catalog.preview';
/** A preview answers for this long; the client gives up well before. */
const PREVIEW_TTL_MS = 10 * 60_000;

/**
 * v0.30 `POST /api/listings/preview {url}`: asks the worker for one fresh read of a pasted link so the item form can
 * fill in. Same cleaning and target checks as `trackUrl` (R1, C1-4), its own daily cap, and a private `link_previews`
 * row: it never reads or writes listings or products, so its answer and timing are the same whether or not anyone
 * already tracks the page (A7). An Amazon link Pricekin doesn't read fails at once with no fetch.
 * @returns The preview id (the `?t=` ticket) and the link's store name.
 * @throws HttpError bad_request (bad/unsafe/redirector URL), conflict (daily preview cap).
 */
export async function requestPreview(url: string, userId: string): Promise<{ ticket: string; store: string | null }> {
  const { url: clean } = cleanUrl(url);
  assertPublicTarget(clean);
  const [d] = await query<{ n: string }>("select count(*) n from link_previews where user_id = $1 and created_at >= now() - interval '1 day'", [userId]);
  if (Number(d!.n) >= MAX_PREVIEWS_PER_USER_DAY) throw new HttpError('conflict', 409, 'too many link look-ups today');
  const unread = amazonUnread(clean, await instanceCurrency());
  const [p] = await query<{ id: string }>(
    `insert into link_previews (user_id, url, state, fail_reason) values ($1, $2, $3, $4) returning id`,
    [userId, clean, unread ? 'failed' : 'pending', unread ? 'amazon' : null],
  );
  if (!unread) await query('insert into jobs (kind, payload) values ($1, $2)', [PREVIEW_JOB, JSON.stringify({ previewId: p!.id })]);
  return { ticket: p!.id, store: storeNameOf(clean) };
}

/**
 * `catalog.preview` job: one fresh fetch + extract of the preview's URL (the same polite S1 path and adapters as page
 * checks), then the page's picture through the S2 image path. Stores only page-extracted fields on the preview row;
 * every failure (blocked, robots, no product, timeout, redirector) becomes `failed` with its reason. Never throws for a
 * page problem, so a bad page isn't retried.
 * @param deps The extract/image fetch (tests inject them).
 */
export async function runPreview(
  previewId: string,
  signal: AbortSignal,
  deps: { extract: (u: URL, s: AbortSignal) => Promise<import('./adapters/types').Extracted>; imageFetch: import('@/lib/images/store').ImageFetch },
): Promise<void> {
  const [p] = await query<{ url: string; state: string }>('select url, state from link_previews where id = $1', [previewId]);
  if (!p || p.state !== 'pending') return;
  let ex;
  try {
    ex = await deps.extract(new URL(p.url), AbortSignal.any([signal, AbortSignal.timeout(EXTRACT_TIMEOUT_MS)]));
    if (ex.finalUrl && (isRedirectLink(ex.finalUrl) || hasAffiliateParams(ex.finalUrl))) throw new GoneError(REDIRECT_LINK_MESSAGE);
  } catch (err) {
    if (signal.aborted) throw err;
    await query("update link_previews set state = 'failed', fail_reason = $2 where id = $1", [previewId, failReasonOf(err)]);
    return;
  }
  await query(
    `update link_previews set state = 'ready', title = $2, price_cents = $3, in_stock = $4, category = $5, image_done = $6 where id = $1`,
    [previewId, ex.title.slice(0, 300), ex.priceCents, ex.inStock, ex.category?.slice(0, 100) ?? null, !ex.imageUrl],
  );
  if (!ex.imageUrl) return;
  let imageId: string | null = null;
  try {
    imageId = await storeImage(await downloadImage(ex.imageUrl, deps.imageFetch, signal));
  } catch (err) {
    if (signal.aborted) throw err;
  }
  await query('update link_previews set image_id = $2, image_done = true where id = $1', [previewId, imageId]);
}

/**
 * v0.30 `GET /api/listings/preview?t=<id>`: the caller's own preview (anyone else, or older than 10 minutes: 404).
 * Plain data only, and our own image id (S2/S3).
 */
export async function readPreview(id: string, userId: string): Promise<LinkPreview> {
  const [r] = await query<{ url: string; state: 'pending' | 'ready' | 'failed'; title: string | null; price_cents: number | null; in_stock: boolean | null; category: string | null; image_id: string | null; image_done: boolean; fail_reason: FailReason | null }>(
    `select url, state, title, price_cents, in_stock, category, image_id, image_done, fail_reason from link_previews
      where id = $1 and user_id = $2 and created_at > now() - make_interval(secs => $3::float8)`,
    [id, userId, PREVIEW_TTL_MS / 1000],
  );
  if (!r) throw new HttpError('not_found', 404);
  const store = storeNameOf(r.url);
  if (r.state === 'pending') return { state: 'pending', store };
  if (r.state === 'failed') return { state: 'failed', store, failReason: r.fail_reason };
  return { state: 'ready', store, title: r.title ?? '', imageId: r.image_id, imagePending: !r.image_done, category: r.category, priceCents: r.price_cents, inStock: r.in_stock };
}

/** Hourly (with the image sweep): previews older than a day go, so their pictures can be swept too. */
export async function sweepPreviews(): Promise<void> {
  await query("delete from link_previews where created_at < now() - interval '1 day'");
}
