import { setTimeout as sleep } from 'node:timers/promises';
import { pool, tx } from '@/lib/db';
import {
  JOB_TIMEOUT_MS, JOB_TIMEOUTS_MS, LISTING_LEASE_MS, SHUTDOWN_GRACE_MS, SOLO_KINDS, WORKER_CONCURRENCY, WORKER_IDLE_MS,
} from '@/lib/ingest/caps';
import { checkListing } from '@/lib/ingest/check';
import { safeMessage } from '@/lib/ingest/errors';
import type { JobHandlers } from '@/lib/types';
import { RECURRING, registry as defaultRegistry } from './registry';

const MAX_ATTEMPTS = 5;
const STALE_LOCK = '10 minutes';

type Job = { id: string; kind: string; payload: unknown; attempts: number; dedupe_key: string | null };
type Recurring = { kind: string; everyMs: number }[];

/** Worker knobs; defaults come from `caps.ts`. Tests override. */
export type WorkerOpts = {
  registry?: Readonly<JobHandlers>;
  /** Hourly kinds kept as exactly one pending row each (defaults to registry's RECURRING). */
  recurring?: Recurring;
  concurrency?: number;
  idleMs?: number;
  graceMs?: number;
  /** Per-job time box; defaults to JOB_TIMEOUTS_MS[kind] ?? JOB_TIMEOUT_MS. */
  jobTimeoutMs?: number;
  /** Listing check; defaults to `checkListing`. */
  check?: (listingId: string, signal: AbortSignal) => Promise<void>;
  /** Called at the top of every loop pass (liveness: heartbeat + stall watchdog in `index.ts`). */
  onTick?: () => void;
};

/**
 * Claims one due job (or one whose lock went stale). A job already at MAX_ATTEMPTS (its runner
 * died mid-job) is parked as dead (`run_at = infinity`) instead of run again.
 * @param exclude Ids still running in this process (a hung handler must not be re-run concurrently).
 * @param skipKinds Kinds not to claim now (a one-at-a-time kind already running here).
 * @returns The job to run, `'parked'` if one was parked, or null when the queue is idle.
 */
export async function claimJob(exclude: string[] = [], skipKinds: string[] = []): Promise<Job | 'parked' | null> {
  return tx(async (c) => {
    const { rows } = await c.query<Job>(
      `select id, kind, payload, attempts, dedupe_key from jobs
        where run_at <= now() and (locked_at is null or locked_at < now() - $1::interval) and id <> all($2::bigint[])
          and kind <> all($3::text[])
        order by run_at, id
        limit 1
        for update skip locked`,
      [STALE_LOCK, exclude, skipKinds],
    );
    const job = rows[0];
    if (!job) return null;
    if (job.attempts >= MAX_ATTEMPTS) {
      // a parked recurring row would block its kind forever (unique dedupe_key): reschedule it instead
      await c.query(
        `update jobs set locked_at = null, run_at = case when dedupe_key is null then 'infinity'::timestamptz else now() + interval '1 hour' end,
                attempts = case when dedupe_key is null then attempts else 0 end,
                last_error = coalesce(last_error, 'max attempts reached (stale lock)') where id = $1`,
        [job.id],
      );
      return 'parked';
    }
    await c.query('update jobs set locked_at = now(), attempts = attempts + 1 where id = $1', [job.id]);
    return job;
  });
}

/**
 * Leases up to `n` due listings (one per retailer, none from `busy`) by pushing `next_check_at`
 * out; a crashed worker's lease simply expires. Only tracked listings are checked.
 * @returns Leased listing ids with their retailer.
 */
export async function claimListings(n: number, busy: string[]): Promise<{ id: string; retailer: string }[]> {
  if (n <= 0) return [];
  const { rows } = await pool.query<{ id: string; retailer: string }>(
    `with picked as (
       select id from (
         select distinct on (l.retailer) l.id, l.next_check_at from listings l
          where l.status in ('ok', 'error') and l.next_check_at <= now() and l.retailer <> all($2::text[])
            and exists (select 1 from listing_trackers t where t.listing_id = l.id)
          order by l.retailer, l.next_check_at) d
        order by next_check_at limit $1),
     locked as (select l.id from listings l join picked using (id) for update of l skip locked)
     update listings set next_check_at = now() + make_interval(secs => $3::float8)
      where id in (select id from locked) returning id, retailer`,
    [n, busy, LISTING_LEASE_MS / 1000],
  );
  return rows;
}

/** Runs one job under a time box: delete on success; back off or park on failure; on shutdown release it unspent. */
async function runJob(job: Job, registry: Readonly<JobHandlers>, recurring: Recurring, signal: AbortSignal, released: { done: boolean }, timeoutMs: number, running: Map<string, string>): Promise<void> {
  const handler = registry[job.kind];
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  let timer: NodeJS.Timeout | undefined;
  try {
    if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
    // race the handler against the time box: one that ignores its signal still frees the slot
    const work = Promise.resolve().then(() => handler(job.payload, ctl.signal));
    running.set(job.id, job.kind);
    void work.catch(() => {}).finally(() => running.delete(job.id));
    await Promise.race([
      work,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          ctl.abort();
          rej(new Error(`job timed out after ${timeoutMs} ms`));
        }, timeoutMs);
      }),
    ]);
    const every = job.dedupe_key ? recurring.find((r) => r.kind === job.kind)?.everyMs : undefined;
    // recurring: re-enqueue in place (always exactly one pending row); otherwise the job is done
    if (every) {
      await pool.query(
        `update jobs set locked_at = null, attempts = 0, last_error = null, run_at = now() + make_interval(secs => $2::float8) where id = $1`,
        [job.id, every / 1000],
      );
    } else await pool.query('delete from jobs where id = $1', [job.id]);
    released.done = true;
  } catch (err) {
    if (released.done) return;
    released.done = true;
    if (signal.aborted) {
      // shutdown, not a failure: unlock and give the attempt back
      await pool.query('update jobs set locked_at = null, attempts = greatest(attempts - 1, 0) where id = $1', [job.id]);
      return;
    }
    const attempts = job.attempts + 1;
    const message = safeMessage(err, 2000);
    await pool.query(
      `update jobs set locked_at = null, last_error = $2,
              run_at = case when $3::int >= $4::int then (case when dedupe_key is null then 'infinity'::timestamptz else now() + interval '1 hour' end)
                            else now() + make_interval(secs => 30 * power(2, $3::int)) end,
              attempts = case when $3::int >= $4::int and dedupe_key is not null then 0 else attempts end
        where id = $1`,
      [job.id, message, attempts, MAX_ATTEMPTS],
    );
    console.error(JSON.stringify({ msg: 'job failed', id: job.id, kind: job.kind, attempts, error: message }));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** Inserts the single pending row for each recurring kind if it is missing (first boot, or deleted). */
async function ensureRecurring(recurring: Recurring): Promise<void> {
  for (const r of recurring) {
    await pool.query("insert into jobs (kind, dedupe_key) values ($1, $1) on conflict (dedupe_key) where dedupe_key is not null do nothing", [r.kind]);
  }
}

/** Unlocks a leased listing so it is retried immediately. */
const releaseListing = (id: string) => pool.query('update listings set next_check_at = now() where id = $1', [id]);

/**
 * The worker loop: jobs queue + due listings under one concurrency bound. When `signal` aborts it
 * stops claiming, aborts in-flight work through the same signal, waits up to the grace period,
 * then releases every lock still held (jobs keep their attempt count, listings become due) and returns.
 * @param signal Shutdown signal (SIGTERM/SIGINT in production).
 */
export async function runWorker(signal: AbortSignal, o: WorkerOpts = {}): Promise<void> {
  const registry = o.registry ?? defaultRegistry;
  const recurring = o.recurring ?? RECURRING;
  const concurrency = o.concurrency ?? WORKER_CONCURRENCY;
  const idleMs = o.idleMs ?? WORKER_IDLE_MS;
  const grace = o.graceMs ?? SHUTDOWN_GRACE_MS;
  const jobTimeout = (kind: string) => o.jobTimeoutMs ?? (Object.hasOwn(JOB_TIMEOUTS_MS, kind) ? JOB_TIMEOUTS_MS[kind] : undefined) ?? JOB_TIMEOUT_MS;
  const running = new Map<string, string>(); // job id -> kind, until its handler settles
  const check = o.check ?? ((id, s) => checkListing(id, s));

  const inflight = new Set<Promise<void>>();
  const held = new Map<Promise<void>, () => Promise<unknown>>(); // lock-release per task
  const busy = new Map<string, number>(); // retailer -> in-flight listing checks
  let lastEnsure = 0;

  const start = (p: Promise<void>, release: () => Promise<unknown>) => {
    const t: Promise<void> = p.catch((err: unknown) => console.error('task failed', safeMessage(err))).finally(() => {
      inflight.delete(t);
      held.delete(t);
    });
    inflight.add(t);
    held.set(t, release);
  };

  while (!signal.aborted) {
    o.onTick?.();
    let claimed = 0;
    try {
      if (Date.now() - lastEnsure > 30_000) {
        lastEnsure = Date.now();
        await ensureRecurring(recurring);
      }
      while (inflight.size < concurrency && !signal.aborted) {
        const kinds = [...running.values()];
        const job = await claimJob([...running.keys()], SOLO_KINDS.filter((k) => kinds.includes(k)));
        if (!job) break;
        claimed++;
        if (job === 'parked') continue;
        const flag = { done: false };
        start(runJob(job, registry, recurring, signal, flag, jobTimeout(job.kind), running), async () => {
          if (flag.done) return;
          flag.done = true;
          await pool.query('update jobs set locked_at = null, attempts = greatest(attempts - 1, 0) where id = $1', [job.id]);
        });
      }
      if (!signal.aborted) {
        for (const l of await claimListings(concurrency - inflight.size, [...busy].filter(([, n]) => n > 0).map(([r]) => r))) {
          claimed++;
          busy.set(l.retailer, (busy.get(l.retailer) ?? 0) + 1);
          let freed = false;
          const done = () => {
            if (!freed) busy.set(l.retailer, (busy.get(l.retailer) ?? 1) - 1);
            freed = true;
          };
          start(
            check(l.id, signal)
              .catch(async (err: unknown) => {
                if (signal.aborted) await releaseListing(l.id);
                else console.error('check failed', l.id, safeMessage(err));
              })
              .finally(done),
            async () => {
              done();
              await releaseListing(l.id);
            },
          );
        }
      }
    } catch (err) {
      console.error('claim failed', safeMessage(err));
    }
    if (signal.aborted) break;
    if (!claimed || inflight.size >= concurrency) {
      await Promise.race([sleep(claimed ? 1000 : idleMs, undefined, { signal }).catch(() => {}), ...(inflight.size ? [...inflight] : [])]);
    }
  }

  // Shutdown: in-flight work already sees the aborted signal; give it a moment, then force-release.
  const graceTimer = new AbortController();
  await Promise.race([Promise.allSettled([...inflight]), sleep(grace, undefined, { signal: graceTimer.signal }).catch(() => {})]);
  graceTimer.abort();
  await Promise.allSettled([...held.values()].map((r) => r()));
}
