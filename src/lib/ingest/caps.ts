// H12 budgets and scheduling constants in one place.

/** Per-user tracked-listing cap. */
export const MAX_TRACKED_PER_USER = 200;
/** v0.18 `track_limit` message; the UI adds a link to the tracked list. */
export const TRACK_LIMIT_MESSAGE = `You're tracking ${MAX_TRACKED_PER_USER} items, the limit. Untrack one to add more.`;
/** New listings one user may create per day (untracking can't be used to churn the table). */
export const MAX_NEW_LISTINGS_PER_USER_DAY = 50;
/** v0.30: item-form link previews one user may ask for per day (each is one page read). */
export const MAX_PREVIEWS_PER_USER_DAY = 100;
/** v0.31 "Find other stores": links one AI lookup may suggest (each is one page read), and how long a lookup is kept. */
export const MAX_AI_CANDIDATES = 8;
export const STORE_SEARCH_TTL_DAYS = 7;
/** v0.31: the whole Claude turn (pause_turn resumes included), then the job's own time box (turn + page reads). */
export const AI_TURN_MS = 180_000;
export const AI_FIND_JOB_TIMEOUT_MS = 240_000;
/** Global cap on listings that have at least one tracker. */
export const MAX_LISTINGS_GLOBAL = 5000;

/** Healthy listing recheck interval (jittered ±20 %). */
export const CHECK_INTERVAL_MS = 6 * 3600_000;
/** v0.22: an Amazon product page is checked at most this often (also the floor of its error backoff); jittered up to +20 %. */
export const AMAZON_CHECK_INTERVAL_MS = 12 * 3600_000;
/** Error backoff: BASE * 2^fail_count, capped at MAX. */
export const ERROR_BACKOFF_BASE_MS = 15 * 60_000;
export const ERROR_BACKOFF_MAX_MS = 24 * 3600_000;
/** Consecutive 403/429 before a listing is parked as `blocked`. */
export const BLOCKED_AFTER = 3;
/** v0.18: failed checks (fail_count) ending in a page over MAX_HTML_BYTES before a listing is `unsupported`. A page with no readable product never parks: it backs off as `error`, at most ERROR_BACKOFF_MAX_MS (a day) apart. */
export const UNSUPPORTED_AFTER = 3;

/** Global in-flight outbound fetch cap and per-host spacing (H12). */
export const FETCH_CONCURRENCY = 4;
export const HOST_INTERVAL_MS = 5000;
/** Max HTML bytes parsed and per-extract time box. */
export const MAX_HTML_BYTES = 2 * 1024 * 1024;
export const EXTRACT_TIMEOUT_MS = 20_000;

/** Lease a claimed listing holds (next_check_at pushed out) while a check runs. */
export const LISTING_LEASE_MS = 10 * 60_000;
/** Worker: in-flight tasks, idle poll, job timeout, shutdown grace. */
export const WORKER_CONCURRENCY = 4;
export const WORKER_IDLE_MS = 2000;
export const JOB_TIMEOUT_MS = 60_000;
/** Job kinds with a longer time box than JOB_TIMEOUT_MS. */
export const JOB_TIMEOUTS_MS: Readonly<Record<string, number>> = { 'catalog.ai_find_stores': AI_FIND_JOB_TIMEOUT_MS };
/** Job kinds that run one at a time per worker, so minutes-long AI lookups never take every slot from pushes and checks. */
export const SOLO_KINDS: readonly string[] = ['catalog.ai_find_stores'];
export const SHUTDOWN_GRACE_MS = 10_000;

