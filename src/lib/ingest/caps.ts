// H12 budgets and scheduling constants in one place.

/** Per-user tracked-listing cap. */
export const MAX_TRACKED_PER_USER = 200;
/** Global listing cap. */
export const MAX_LISTINGS_GLOBAL = 5000;

/** Healthy listing recheck interval (jittered ±20 %). */
export const CHECK_INTERVAL_MS = 6 * 3600_000;
/** Error backoff: BASE * 2^fail_count, capped at MAX. */
export const ERROR_BACKOFF_BASE_MS = 15 * 60_000;
export const ERROR_BACKOFF_MAX_MS = 24 * 3600_000;
/** Consecutive 403/429 before a listing is parked as `blocked`. */
export const BLOCKED_AFTER = 3;

/** Global in-flight outbound fetch cap and per-host spacing (H12). */
export const FETCH_CONCURRENCY = 4;
export const HOST_INTERVAL_MS = 5000;
/** Max HTML bytes parsed and per-extract time box. */
export const MAX_HTML_BYTES = 2 * 1024 * 1024;
export const EXTRACT_TIMEOUT_MS = 20_000;

/** Licence retention (hours) for price points sourced from licensed APIs; the worker sweeps older rows. */
export const RETENTION_HOURS: Record<string, number> = { 'bestbuy.com': 72, 'ebay.com': 6 };

/** Retailers whose listing price points are deleted when the listing ends (eBay licence). */
export const DELETE_ON_GONE = new Set(['ebay.com']);
/** Lease a claimed listing holds (next_check_at pushed out) while a check runs. */
export const LISTING_LEASE_MS = 10 * 60_000;
/** Worker: in-flight tasks, idle poll, job timeout, shutdown grace, retention sweep cadence. */
export const WORKER_CONCURRENCY = 4;
export const WORKER_IDLE_MS = 2000;
export const JOB_TIMEOUT_MS = 60_000;
export const SHUTDOWN_GRACE_MS = 10_000;
export const SWEEP_EVERY_MS = 10 * 60_000;
