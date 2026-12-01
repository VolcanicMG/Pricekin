import 'server-only';
import type { SuggestionCard } from '@/lib/ai/cards';
import { query } from '@/lib/db';
import { externalHistoryFor } from '@/lib/deals/product';
import { HttpError } from '@/lib/http/errors';
import { knownStores } from '@/lib/ingest/checkUrl';
import { instanceCurrency } from '@/lib/ingest/currency';
import { trackUrl } from '@/lib/ingest/track';

type Row = { id: string; saved_search_id: string; q: string; url: string; title: string; retailer: string; price_cents: number; in_stock: boolean; external_id: string | null; image_id: string | null; checked_at: Date };

/** Open AI suggestions across the caller's saved searches, newest first (owner only; ≤100). */
export async function listSuggestions(userId: string): Promise<SuggestionCard[]> {
  const rows = await query<Row>(
    `select g.id, g.saved_search_id, s.q, g.url, g.title, g.retailer, g.price_cents, g.in_stock, g.external_id, g.image_id, g.checked_at
       from saved_search_suggestions g join saved_searches s on s.id = g.saved_search_id
      where s.user_id = $1 and g.status = 'new' order by g.checked_at desc, g.id limit 100`,
    [userId],
  );
  const currency = await instanceCurrency();
  const known = await knownStores(rows.map((r) => r.retailer), userId);
  return rows.map((r) => ({
    suggestionId: r.id, searchId: r.saved_search_id, q: r.q,
    kind: 'page', productId: null, title: r.title, imageId: r.image_id, priceCents: r.price_cents, currency, inStock: r.in_stock,
    retailer: r.retailer, storeUrl: r.url, camelUrl: externalHistoryFor([{ retailer: r.retailer, url: r.url, external_id: r.external_id }])?.url ?? null,
    verdict: null, ranges: [], reason: null, checkedAt: r.checked_at.toISOString(), newStore: !known.has(r.retailer),
  }));
}

/** An open suggestion of one of the caller's searches; 404 for anyone else's, decided or unknown ones. */
async function own(userId: string, id: string): Promise<{ url: string }> {
  const [r] = await query<{ url: string }>(
    `select g.url from saved_search_suggestions g join saved_searches s on s.id = g.saved_search_id
      where g.id = $2 and s.user_id = $1 and g.status = 'new'`,
    [userId, id],
  );
  if (!r) throw new HttpError('not_found');
  return r;
}

/** Track: the owner's explicit choice, through `trackUrl` (R1, caps). Marks the suggestion decided. */
export async function trackSuggestion(userId: string, id: string): Promise<{ productId: string }> {
  const { url } = await own(userId, id);
  const { productId } = await trackUrl(url, userId);
  await query("update saved_search_suggestions set status = 'tracked' where id = $1", [id]);
  return { productId };
}

/** Dismiss: never suggested again for this search. */
export async function dismissSuggestion(userId: string, id: string): Promise<void> {
  await own(userId, id);
  await query("update saved_search_suggestions set status = 'dismissed' where id = $1", [id]);
}
