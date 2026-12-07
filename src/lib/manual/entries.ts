import 'server-only';
import { scoreDeal } from '@/lib/deals/score';
import { pool, query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { bool, int, nullable, obj, opt, str, url, type Infer, type Validator } from '@/lib/http/validate';
import { cleanUrl, isRedirectLink, REDIRECT_LINK_MESSAGE, vouchedUrl } from '@/lib/ingest/cleanUrl';
import type { DealStats, ManualEntry, ManualEntryPage, ManualPrice } from '@/lib/types';
import { isUniqueViolation, notFound, uuid } from '@/lib/wishlist/common';

// v0.26: everything here reads/writes only manual_entries/manual_prices, always scoped to the owner (H9: else 404).
export const MAX_ENTRIES_PER_USER = 500;
export const MAX_PRICES_PER_ENTRY = 5000;
const PAGE_PRICES = 2000;
/** A typed price this old gets a "may have changed" reason. */
export const MANUAL_STALE_DAYS = 14;
const CENTS = int({ min: 0, max: 1_000_000_000 });

/** An ISO-8601 timestamp with `Z` or an explicit offset (never server-local), no later than a minute from now, not before 2000. */
const pastTime = (): Validator<Date> => (v, path = '') => {
  const s = str({ max: 40 })(v, path);
  const d = new Date(s);
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(s) || Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 60_000 || d.getUTCFullYear() < 2000) {
    throw new HttpError('bad_request', 400, `${path}: expected a past ISO timestamp`);
  }
  return d;
};

const priceShape = { cents: CENTS, inStock: opt(bool()), listCents: opt(nullable(CENTS)), note: opt(str({ max: 200 })) };

/** POST /api/manual. `fromListingId` prefills from a listing the caller tracks ("Track this manually instead"). */
export const createBody = obj({
  title: opt(str({ min: 1, max: 300 })),
  store: opt(str({ max: 100 })),
  url: opt(nullable(url())),
  notes: opt(str({ max: 2000 })),
  targetPriceCents: opt(nullable(CENTS)),
  price: opt(obj(priceShape)),
  fromListingId: opt(uuid()),
});

/** PATCH /api/manual/:id. */
export const patchBody = obj({
  title: opt(str({ min: 1, max: 300 })),
  store: opt(str({ max: 100 })),
  url: opt(nullable(url())),
  notes: opt(str({ max: 2000 })),
  targetPriceCents: opt(nullable(CENTS)),
});

/** POST /api/manual/:id/prices. `observedAt` defaults to now. */
export const priceBody = obj({ ...priceShape, observedAt: opt(pastTime()) });

/** `?at=` of DELETE /api/manual/:id/prices. */
export const priceAt = pastTime();

/** R1: same cleaning as every other stored URL; redirector links are refused. */
function clean(u: string | null | undefined): string | null | undefined {
  if (u == null) return u;
  const r = cleanUrl(u).url;
  if (isRedirectLink(r)) throw new HttpError('bad_request', 400, REDIRECT_LINK_MESSAGE);
  return r;
}

type EntryRow = {
  id: string; title: string; store: string; url: string | null; notes: string; target_price_cents: number | null; created_at: Date;
  observed_at: Date | null; price_cents: number | null; in_stock: boolean | null; list_price_cents: number | null; note: string | null;
};
type PriceRow = { observed_at: Date; price_cents: number; in_stock: boolean; list_price_cents: number | null; note: string };

const ENTRY_SQL = `
  select e.id, e.title, e.store, e.url, e.notes, e.target_price_cents, e.created_at,
         p.observed_at, p.price_cents, p.in_stock, p.list_price_cents, p.note
    from manual_entries e
    left join lateral (select * from manual_prices mp where mp.entry_id = e.id order by mp.observed_at desc limit 1) p on true
   where e.user_id = $1`;

const toPrice = (r: PriceRow): ManualPrice => ({ observedAt: r.observed_at.toISOString(), cents: r.price_cents, inStock: r.in_stock, listCents: r.list_price_cents, note: r.note });

function toEntry(r: EntryRow): ManualEntry {
  const current = r.observed_at ? toPrice(r as PriceRow) : null;
  return {
    id: r.id, title: r.title, store: r.store, url: r.url, notes: r.notes, targetPriceCents: r.target_price_cents, createdAt: r.created_at.toISOString(),
    current, targetReached: !!current && r.target_price_cents !== null && current.cents <= r.target_price_cents,
  };
}

/** The caller's live entries, oldest first. */
export async function listEntries(userId: string): Promise<ManualEntry[]> {
  return (await query<EntryRow>(`${ENTRY_SQL} order by e.created_at, e.id`, [userId])).map(toEntry);
}

async function entryOr404(userId: string, id: string, db: Db = pool): Promise<ManualEntry> {
  const [r] = await query<EntryRow>(`${ENTRY_SQL} and e.id = $2`, [userId, id], db);
  if (!r) throw notFound();
  return toEntry(r);
}

/**
 * Deal stats over this entry's prices only, with the catalog's formula (`scoreDeal`): the store is the only
 * "retailer", so there is never a cross-store comparison. `productId` is the entry id.
 */
export async function manualDealStats(entry: ManualEntry, db: Db = pool): Promise<DealStats> {
  const [cur] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'", [], db);
  const currency = typeof cur?.value === 'string' && cur.value ? cur.value : 'USD';
  const series = await query<{ day: Date; cents: number }>(
    `select date_trunc('day', observed_at, 'UTC') as day, min(price_cents)::int as cents from manual_prices
      where entry_id = $1 and in_stock and observed_at >= now() - interval '365 days' group by 1 order by 1`,
    [entry.id],
    db,
  );
  const [f] = await query<{ first: Date | null }>('select min(observed_at) as first from manual_prices where entry_id = $1', [entry.id], db);
  const c = entry.current;
  const current = c ? { cents: c.cents, retailer: entry.store || 'Manual', listingId: entry.id, inStock: c.inStock } : null;
  const listCents = c?.listCents ?? null;
  const score = scoreDeal({ now: new Date(), currency, current, listCents, others: [], series, firstSeen: f?.first ?? null });
  // scoreDeal's staleDays wording ("last price check failed") doesn't fit a typed price, so say it plainly
  const age = c ? Math.floor((Date.now() - Date.parse(c.observedAt)) / 86_400_000) : 0;
  if (age >= MANUAL_STALE_DAYS) score.reasons.push(`Your latest price is ${age} days old, so it may have changed since.`);
  return { productId: entry.id, currency, current, listCents, otherRetailers: [], ...score };
}

/** GET /api/manual/:id. */
export async function getEntryPage(userId: string, id: string): Promise<ManualEntryPage> {
  const entry = await entryOr404(userId, id);
  const prices = await query<PriceRow>(
    'select observed_at, price_cents, in_stock, list_price_cents, note from manual_prices where entry_id = $1 order by observed_at desc limit $2',
    [id, PAGE_PRICES],
  );
  return { ...entry, prices: prices.map(toPrice), deal: await manualDealStats(entry) };
}

/**
 * POST /api/manual. With `fromListingId` (a listing the caller tracks, else 404) the title, store, URL and last
 * known price default to the listing's; the shared listing itself is only read.
 */
export async function createEntry(userId: string, b: Infer<typeof createBody>): Promise<ManualEntry> {
  return tx(async (c) => {
    // Serializes this user's creates so the cap holds.
    await query('select 1 from users where id = $1 for no key update', [userId], c);
    const [{ n }] = (await query<{ n: number }>('select count(*)::int as n from manual_entries where user_id = $1', [userId], c)) as [{ n: number }];
    if (n >= MAX_ENTRIES_PER_USER) throw new HttpError('conflict', 409, `at most ${MAX_ENTRIES_PER_USER} manual entries`);

    let prefill: { title: string; store: string; url: string | null; price: { cents: number; inStock: boolean; listCents: number | null } | null } | null = null;
    if (b.fromListingId) {
      const [l] = await query<{ title: string; retailer: string; url: string; status: string; price_cents: number | null; in_stock: boolean | null; list_price_cents: number | null }>(
        `select p.title, l.retailer, l.url, l.status, pp.price_cents, pp.in_stock, pp.list_price_cents
           from listings l join products p on p.id = l.product_id
           join listing_trackers t on t.listing_id = l.id and t.user_id = $2
           left join lateral (select * from price_points x where x.listing_id = l.id order by x.observed_at desc limit 1) pp on true
          where l.id = $1`,
        [b.fromListingId, userId],
        c,
      );
      if (!l) throw notFound();
      prefill = {
        // R1: only a link the product page would make clickable (vouched); otherwise none
        title: l.title.slice(0, 300) || 'Untitled', store: l.retailer.slice(0, 100), url: vouchedUrl({ url: l.url, status: l.status, hasPrice: l.price_cents !== null }),
        price: l.price_cents === null ? null : { cents: l.price_cents, inStock: l.in_stock ?? true, listCents: l.list_price_cents },
      };
    }
    const title = b.title ?? prefill?.title;
    if (!title) throw new HttpError('bad_request', 400, 'title: required');
    const u = b.url !== undefined ? clean(b.url) : (prefill?.url ?? null);
    const [row] = await query<{ id: string }>(
      `insert into manual_entries (user_id, title, store, url, notes, target_price_cents) values ($1, $2, $3, $4, $5, $6) returning id`,
      [userId, title, b.store ?? prefill?.store ?? '', u ?? null, b.notes ?? '', b.targetPriceCents ?? null],
      c,
    );
    const price = b.price ?? prefill?.price;
    if (price) {
      await query(
        `insert into manual_prices (entry_id, observed_at, price_cents, in_stock, list_price_cents, note) values ($1, date_trunc('milliseconds', now()), $2, $3, $4, $5)`,
        [row!.id, price.cents, price.inStock ?? true, price.listCents ?? null, b.price?.note ?? ''],
        c,
      );
    }
    return entryOr404(userId, row!.id, c);
  });
}

/** PATCH /api/manual/:id. */
export async function updateEntry(userId: string, id: string, b: Infer<typeof patchBody>): Promise<ManualEntry> {
  const set: [string, unknown][] = [];
  if (b.title !== undefined) set.push(['title', b.title]);
  if (b.store !== undefined) set.push(['store', b.store]);
  if (b.url !== undefined) set.push(['url', clean(b.url)]);
  if (b.notes !== undefined) set.push(['notes', b.notes]);
  if (b.targetPriceCents !== undefined) set.push(['target_price_cents', b.targetPriceCents]);
  if (set.length) {
    const rows = await query(
      `update manual_entries set ${set.map(([col], i) => `${col} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2 returning 1`,
      [id, userId, ...set.map(([, v]) => v)],
    );
    if (!rows.length) throw notFound();
  }
  return entryOr404(userId, id);
}

/** DELETE /api/manual/:id: deletes it and its prices (hard delete, so removed entries never pile up past the cap). */
export async function deleteEntry(userId: string, id: string): Promise<void> {
  const rows = await query('delete from manual_entries where id = $1 and user_id = $2 returning 1', [id, userId]);
  if (!rows.length) throw notFound();
}

/** POST /api/manual/:id/prices. 409 for a second price at the same instant or past the per-entry cap. */
export async function addPrice(userId: string, id: string, b: Infer<typeof priceBody>): Promise<ManualEntry> {
  return tx(async (c) => {
    const [e] = await query('select 1 from manual_entries where id = $1 and user_id = $2 for no key update', [id, userId], c);
    if (!e) throw notFound();
    const [{ n }] = (await query<{ n: number }>('select count(*)::int as n from manual_prices where entry_id = $1', [id], c)) as [{ n: number }];
    if (n >= MAX_PRICES_PER_ENTRY) throw new HttpError('conflict', 409, `at most ${MAX_PRICES_PER_ENTRY} prices per entry`);
    try {
      await query(
        `insert into manual_prices (entry_id, observed_at, price_cents, in_stock, list_price_cents, note)
         values ($1, coalesce($2::timestamptz, date_trunc('milliseconds', now())), $3, $4, $5, $6)`,
        [id, b.observedAt ?? null, b.cents, b.inStock ?? true, b.listCents ?? null, b.note ?? ''],
        c,
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError('conflict', 409, 'there is already a price at that time');
      throw err;
    }
    return entryOr404(userId, id, c);
  });
}

/** DELETE /api/manual/:id/prices?at=: removes one mistaken price. */
export async function deletePrice(userId: string, id: string, at: Date): Promise<void> {
  const rows = await query(
    `delete from manual_prices mp using manual_entries e
      where mp.entry_id = e.id and e.id = $1 and e.user_id = $2 and mp.observed_at = $3 returning 1`,
    [id, userId, at],
  );
  if (!rows.length) throw notFound();
}

/** Account deletion (v0.26): the user's manual entries and prices go, in the caller's transaction. */
export async function deleteManualForUser(userId: string, db: Db): Promise<void> {
  await query('delete from manual_entries where user_id = $1', [userId], db);
}
