import { jobs as catalogJobs } from '@/lib/ingest/jobs';
import { jobs as wishlistJobs } from '@/lib/wishlist/jobs';
import type { JobHandlers } from '@/lib/types';

const merged: JobHandlers = {};
for (const [domain, handlers] of Object.entries({ catalog: catalogJobs, wishlist: wishlistJobs })) {
  for (const [kind, fn] of Object.entries(handlers)) {
    if (Object.hasOwn(merged, kind)) throw new Error(`job kind "${kind}" registered twice (${domain})`);
    merged[kind] = fn;
  }
}

/** Every job handler by `jobs.kind`. Duplicate kinds across domains fail at boot. */
export const registry: Readonly<JobHandlers> = merged;
