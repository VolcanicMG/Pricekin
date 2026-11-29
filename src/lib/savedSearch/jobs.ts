import 'server-only';
import { query, tx } from '@/lib/db';
import { JOB_TIMEOUT_MS } from '@/lib/ingest/caps';
import type { JobHandlers } from '@/lib/types';
import { runSavedSearch, type DueSearch } from './run';

/** Stop claiming when less than this much of the job's time box remains. */
const MARGIN_MS = 10_000;

/** Claims ONE due search of an active user (C10-1) and pushes its `next_run_at` a day out, so a crash can't hot-loop. */
async function claimOne(): Promise<DueSearch | null> {
  return tx(async (db) => {
    const { rows } = await db.query<DueSearch>(
      `select s.id, s.user_id, s.q, s.max_cents, s.ai_discovery from saved_searches s
         join users u on u.id = s.user_id and u.status = 'active'
        where s.next_run_at <= now() order by s.next_run_at limit 1 for update of s skip locked`,
    );
    const row = rows[0];
    if (row) await db.query("update saved_searches set next_run_at = now() + interval '1 day' where id = $1", [row.id]);
    return row ?? null;
  });
}

/**
 * `catalog.saved_search` (RECURRING hourly): claims and runs one due search at a time (so an abort or the time box
 * never strands claimed-but-unrun searches) until none are due, the signal aborts, or the time box is nearly spent.
 */
export const jobs: JobHandlers = {
  'catalog.saved_search': async (_payload, signal) => {
    const stopAt = Date.now() + JOB_TIMEOUT_MS - MARGIN_MS;
    while (!signal.aborted && Date.now() < stopAt) {
      const s = await claimOne();
      if (!s) return;
      try {
        await runSavedSearch(s, signal);
      } catch (err) {
        console.error('catalog.saved_search failed', s.id, err instanceof Error ? err.message : 'error'); // never retry-loop one bad search
        if (signal.aborted) await query('update saved_searches set next_run_at = now() where id = $1', [s.id]);
      }
    }
  },
};
