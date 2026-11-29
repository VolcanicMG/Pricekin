import 'server-only';
import { tx } from '@/lib/db';
import type { JobHandlers } from '@/lib/types';
import { runSavedSearch, type DueSearch } from './run';

const BATCH = 50;

/** Claims due searches and pushes `next_run_at` a day out first, so a crash can't hot-loop. */
async function claimDue(): Promise<DueSearch[]> {
  return tx(async (db) => {
    const { rows } = await db.query<DueSearch>(
      `select id, user_id, q, max_cents, ai_discovery from saved_searches
        where next_run_at <= now() order by next_run_at limit $1 for update skip locked`,
      [BATCH],
    );
    if (rows.length) await db.query("update saved_searches set next_run_at = now() + interval '1 day' where id = any($1::uuid[])", [rows.map((r) => r.id)]);
    return rows;
  });
}

/** `catalog.saved_search` (RECURRING hourly): runs each due saved search once a day; stops between searches on abort. */
export const jobs: JobHandlers = {
  'catalog.saved_search': async (_payload, signal) => {
    for (const s of await claimDue()) {
      if (signal.aborted) return;
      try {
        await runSavedSearch(s, signal);
      } catch (err) {
        console.error('catalog.saved_search failed', s.id, err instanceof Error ? err.message : 'error'); // never retry-loop one bad search
      }
    }
  },
};
