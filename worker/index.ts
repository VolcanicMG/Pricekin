import { setTimeout as sleep } from 'node:timers/promises';
import { pool, tx } from '@/lib/db';
import { registry } from './registry';

const IDLE_MS = 2000;
const MAX_ATTEMPTS = 5;
const STALE_LOCK = '10 minutes';

type Job = { id: string; kind: string; payload: unknown; attempts: number };

let stopping = false;
const ac = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    stopping = true;
    ac.abort();
  });
}

/**
 * Claims one due job (or one whose lock went stale), marking it locked. A job already at
 * MAX_ATTEMPTS (its runner died mid-job) is parked as dead instead of run again.
 * @returns The job to run, `'parked'` if one was parked, or null when the queue is idle.
 */
async function claim(): Promise<Job | 'parked' | null> {
  return tx(async (c) => {
    const { rows } = await c.query<Job>(
      `select id, kind, payload, attempts from jobs
        where run_at <= now() and (locked_at is null or locked_at < now() - $1::interval)
        order by run_at, id
        limit 1
        for update skip locked`,
      [STALE_LOCK],
    );
    const job = rows[0];
    if (!job) return null;
    if (job.attempts >= MAX_ATTEMPTS) {
      await c.query(
        `update jobs set locked_at = null, run_at = 'infinity',
                last_error = coalesce(last_error, 'max attempts reached (stale lock)') where id = $1`,
        [job.id],
      );
      return 'parked';
    }
    await c.query('update jobs set locked_at = now(), attempts = attempts + 1 where id = $1', [job.id]);
    return job;
  });
}

/** Runs one job: delete on success; on failure back off exponentially, or park as dead (`run_at = infinity`). */
async function runOne(job: Job): Promise<void> {
  const handler = registry[job.kind];
  try {
    if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
    await handler(job.payload, ac.signal);
    await pool.query('delete from jobs where id = $1', [job.id]);
  } catch (err) {
    const attempts = job.attempts + 1;
    const message = String((err as Error)?.message ?? err).slice(0, 2000);
    await pool.query(
      `update jobs set locked_at = null, last_error = $2,
              run_at = case when $3::int >= $4::int then 'infinity'::timestamptz
                            else now() + make_interval(secs => 30 * power(2, $3::int)) end
        where id = $1`,
      [job.id, message, attempts, MAX_ATTEMPTS],
    );
    console.error(JSON.stringify({ msg: 'job failed', id: job.id, kind: job.kind, attempts, error: message }));
  }
}

// catalog: keep one pending row per RECURRING kind via dedupe_key
// ponytail: one job at a time; catalog adds concurrency + listing checks.
while (!stopping) {
  const job = await claim().catch((err: unknown) => {
    console.error('claim failed', err);
    return null;
  });
  if (job === 'parked') continue;
  if (job) await runOne(job);
  else await sleep(IDLE_MS, undefined, { signal: ac.signal }).catch(() => {});
}
await pool.end();
