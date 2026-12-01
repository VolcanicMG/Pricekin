import { jobs as platformJobs } from '@/lib/auth/jobs';
import { jobs as catalogJobs } from '@/lib/ingest/jobs';
import { jobs as wishlistJobs } from '@/lib/wishlist/jobs';
import type { JobHandlers } from '@/lib/types';

const merged: JobHandlers = {};
for (const [domain, handlers] of Object.entries({ platform: platformJobs, catalog: catalogJobs, wishlist: wishlistJobs })) {
  for (const [kind, fn] of Object.entries(handlers)) {
    if (Object.hasOwn(merged, kind)) throw new Error(`job kind "${kind}" registered twice (${domain})`);
    merged[kind] = fn;
  }
}

/** Every job handler by `jobs.kind`. Duplicate kinds across domains fail at boot. */
export const registry: Readonly<JobHandlers> = merged;

/** Recurring jobs: catalog's worker loop keeps one pending row per kind (`jobs.dedupe_key`) and re-enqueues after each run. */
export const RECURRING: { kind: string; everyMs: number }[] = [
  { kind: 'platform.sweep', everyMs: 3_600_000 },
  { kind: 'wishlist.occasion_lifecycle', everyMs: 3_600_000 },
  { kind: 'catalog.saved_search', everyMs: 3_600_000 },
  { kind: 'catalog.image_sweep', everyMs: 3_600_000 },
  // v0.20: short runs (≤45 s, SearXNG queries ≥8 s apart) often enough to spend the daily budget
  { kind: 'catalog.search_prices', everyMs: 300_000 },
];
