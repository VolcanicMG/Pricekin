import 'server-only';
import { query, tx } from '@/lib/db';
import { trackUrl } from '@/lib/ingest/track';
import { search } from '@/lib/search/search';
import { seams } from './seams';

/** Max new tracks AI discovery may create per search per day (counted in the DB). */
export const MAX_DISCOVERED_PER_DAY = 5;
/** Max new matches (hits + watches + notifications) per run, so a broad query can't spam. */
export const MAX_NEW_MATCHES_PER_RUN = 20;

export type DueSearch = { id: string; user_id: string; q: string; max_cents: number | null; ai_discovery: boolean };

/** Discovery step: track AI-suggested URLs as the owner; returns how many new trackers were created. */
async function discover(s: DueSearch, started: Date, signal?: AbortSignal): Promise<number> {
  const found = await seams.discoverProducts(s.q, s.user_id);
  if (!found) return 0; // AI off or capped: skip quietly, matching still runs
  let created = 0;
  for (const url of found.urls) {
    if (signal?.aborted) break;
    // C10-2: reserve a slot atomically before tracking, release it if no fresh tracker results.
    const slot = await query(
      `update saved_searches set discovered_count = case when discovered_on = current_date then discovered_count + 1 else 1 end, discovered_on = current_date
        where id = $1 and (discovered_on is distinct from current_date or discovered_count < $2) returning discovered_count`,
      [s.id, MAX_DISCOVERED_PER_DAY],
    );
    if (!slot.length) break;
    let fresh = false;
    try {
      const tracked = await trackUrl(url, s.user_id);
      fresh = (await query('select 1 from listing_trackers where listing_id = $1 and user_id = $2 and created_at >= $3', [tracked.listingId, s.user_id, started])).length > 0;
    } catch {
      // bad URL, user cap, global cap: release and try the next one
    }
    if (fresh) created++;
    else await query('update saved_searches set discovered_count = greatest(discovered_count - 1, 0) where id = $1 and discovered_on = current_date', [s.id]);
  }
  return created;
}

/**
 * Runs one saved search now: optional AI discovery (≤5 new tracks/day), then `search()` as the owner (A7 visibility),
 * then for each match not yet in `saved_search_hits` (≤20 per run) inserts the hit, upserts a watch and notifies, in one tx.
 * Reschedules the search a day out.
 * @returns How many new matches were recorded.
 */
export async function runSavedSearch(s: DueSearch, signal?: AbortSignal): Promise<{ newMatches: number }> {
  const started = new Date();
  if (s.ai_discovery) await discover(s, started, signal);

  const { results } = await search({ q: s.q, limit: 50 }, s.user_id);
  const seen = new Set((await query<{ product_id: string }>('select product_id from saved_search_hits where saved_search_id = $1', [s.id])).map((r) => r.product_id));
  const fresh = results.filter((r) => !seen.has(r.productId) && (s.max_cents === null || (r.best !== null && r.best.cents <= s.max_cents))).slice(0, MAX_NEW_MATCHES_PER_RUN);

  let newMatches = 0;
  for (const r of fresh) {
    if (signal?.aborted) break;
    const added = await tx(async (db) => {
      const { rowCount } = await db.query('insert into saved_search_hits (saved_search_id, product_id) values ($1, $2) on conflict do nothing', [s.id, r.productId]);
      if (!rowCount) return false;
      await seams.upsertWatch(s.user_id, r.productId, s.max_cents, s.id, db);
      await seams.notify(s.user_id, 'search_match', { searchId: s.id, q: s.q, productId: r.productId, title: r.title }, db);
      return true;
    });
    if (added) newMatches++;
  }
  await query("update saved_searches set last_run_at = now(), next_run_at = now() + interval '1 day' where id = $1", [s.id]);
  return { newMatches };
}
