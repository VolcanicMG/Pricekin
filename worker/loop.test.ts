import { spawn } from 'node:child_process';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { claimJob, runWorker } from './loop';

afterAll(() => pool.end());
beforeEach(async () => {
  await query('delete from jobs');
});

const enqueue = async (kind: string, payload: unknown = {}) =>
  (await query<{ id: string }>('insert into jobs (kind, payload) values ($1, $2) returning id', [kind, JSON.stringify(payload)]))[0]!.id;
const job = async (id: string) =>
  (await query<{ id: string; locked_at: Date | null; attempts: number; run_at: Date; last_error: string | null }>('select * from jobs where id = $1', [id]))[0];
const until = async (f: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
};
/** Runs the loop until `f` holds, then shuts it down. */
async function withWorker(opts: Parameters<typeof runWorker>[1], f: () => Promise<boolean>) {
  const ac = new AbortController();
  const p = runWorker(ac.signal, { idleMs: 20, graceMs: 300, recurring: [], ...opts });
  try {
    await until(f);
  } finally {
    ac.abort();
    await p;
  }
}

describe('jobs', () => {
  it('runs a job and deletes it; bounds concurrency', async () => {
    let active = 0;
    let peak = 0;
    let ran = 0;
    const registry = {
      'test.k': async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 40));
        active--;
        ran++;
      },
    };
    for (let i = 0; i < 6; i++) await enqueue('test.k');
    await withWorker({ registry, concurrency: 2 }, async () => ran === 6);
    expect(peak).toBe(2);
    await until(async () => (await query('select 1 from jobs')).length === 0);
  });

  it('backs off failures, parks unknown kinds eventually', async () => {
    const id = await enqueue('test.fail');
    const unknown = await enqueue('nope');
    await withWorker({ registry: { 'test.fail': async () => { throw new Error('boom'); } } }, async () => (await job(unknown))?.last_error !== null);
    const j = (await job(id))!;
    expect(j.attempts).toBe(1);
    expect(j.last_error).toBe('boom');
    expect(j.locked_at).toBeNull();
    expect(j.run_at.getTime()).toBeGreaterThan(Date.now());
    expect((await job(unknown))!.last_error).toMatch(/no handler/);
  });

  it('C2-4: jobs.last_error never contains a query string or key', async () => {
    const id = await enqueue('test.leak');
    const registry = { 'test.leak': async () => { throw new Error('fetch https://api.example.com/v1/p.json?apiKey=SECRETKEY failed'); } };
    await withWorker({ registry }, async () => (await job(id))?.last_error !== null);
    const e = (await job(id))!.last_error!;
    expect(e).not.toContain('SECRETKEY');
    expect(e).not.toContain('?');
  });

  it('R-3: a handler that ignores its signal is timed out, frees the slot and is never re-run concurrently', async () => {
    let hung = 0;
    let ok = 0;
    const hungId = await enqueue('test.hung');
    const registry = {
      'test.hung': () => new Promise<void>(() => void hung++),
      'test.ok': async () => void ok++,
    };
    const okId = await enqueue('test.ok');
    let rearmedAt = 0;
    await withWorker({ registry, concurrency: 1, jobTimeoutMs: 100 }, async () => {
      if (!rearmedAt) {
        if (ok === 1 && (await job(hungId))?.last_error) {
          // due again while the first handler is still hung in this process
          await query('update jobs set run_at = now() where id = $1', [hungId]);
          rearmedAt = Date.now();
        }
        return false;
      }
      return Date.now() - rearmedAt > 600;
    });
    expect(hung).toBe(1);
    const j = (await job(hungId))!;
    expect(j.last_error).toMatch(/timed out/);
    expect(j.locked_at).toBeNull();
    expect(await job(okId)).toBeUndefined();
  });

  it('parks a job whose attempts are exhausted by a dead runner', async () => {
    const id = await enqueue('test.k');
    await query("update jobs set attempts = 5, locked_at = now() - interval '1 hour' where id = $1", [id]);
    await withWorker({ registry: { 'test.k': async () => {} } }, async () => (await job(id))!.last_error !== null);
    expect((await job(id))!.last_error).toMatch(/max attempts/);
  });

  it('a one-at-a-time kind already running here is not claimed again; other kinds still are', async () => {
    await enqueue('test.solo');
    const other = await enqueue('test.k');
    const got = await claimJob([], ['test.solo']);
    expect(got !== 'parked' && got?.id).toBe(other);
    expect(await claimJob([other], ['test.solo'])).toBeNull();
  });

  it('calls onTick on every pass, even while idle', async () => {
    let ticks = 0;
    await withWorker({ registry: {}, onTick: () => void ticks++ }, async () => ticks >= 3);
    expect(ticks).toBeGreaterThanOrEqual(3);
  });

  it('on shutdown aborts the handler and leaves the job unlocked, queued, attempt not spent', async () => {
    const id = await enqueue('test.slow');
    let started = false;
    const registry = {
      'test.slow': (_p: unknown, signal: AbortSignal) =>
        new Promise<void>((_res, rej) => {
          started = true;
          signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        }),
    };
    await withWorker({ registry }, async () => started);
    const j = (await job(id))!;
    expect(j.locked_at).toBeNull();
    expect(j.attempts).toBe(0);
    expect(j.last_error).toBeNull();
    expect(j.run_at.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('force-releases a handler that ignores the signal after the grace period', async () => {
    const id = await enqueue('test.deaf');
    let started = false;
    const registry = { 'test.deaf': () => new Promise<void>(() => { started = true; }) };
    await withWorker({ registry, graceMs: 100 }, async () => started);
    const j = (await job(id))!;
    expect(j.locked_at).toBeNull();
    expect(j.attempts).toBe(0);
  });
});

describe('recurring jobs', () => {
  it('keeps exactly one pending row per kind and reschedules it in place after each run', async () => {
    let ran = 0;
    const recurring = [{ kind: 'test.rec', everyMs: 3_600_000 }];
    const registry = { 'test.rec': async () => void ran++ };
    await withWorker({ registry, recurring }, async () => ran === 1 && (await query('select 1 from jobs where locked_at is null and run_at > now()')).length === 1);
    const rows = await query<{ dedupe_key: string; attempts: number; run_at: Date }>("select dedupe_key, attempts, run_at from jobs where kind = 'test.rec'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dedupe_key: 'test.rec', attempts: 0 });
    expect(rows[0]!.run_at.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    // a second worker boot does not add a duplicate
    await withWorker({ registry, recurring }, async () => true);
    expect(await query("select 1 from jobs where kind = 'test.rec'")).toHaveLength(1);
    expect(ran).toBe(1);
  });

  it('a failing recurring job stays a single row (backoff, never duplicated or dead)', async () => {
    const recurring = [{ kind: 'test.recfail', everyMs: 3_600_000 }];
    await withWorker({ registry: { 'test.recfail': async () => { throw new Error('x'); } }, recurring }, async () => (await query("select 1 from jobs where kind = 'test.recfail' and last_error = 'x'")).length === 1);
    expect(await query("select 1 from jobs where kind = 'test.recfail'")).toHaveLength(1);
  });
});

describe('listings', () => {
  async function dueListing(retailer: string, tracked = true) {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`wl${Math.random()}@t`]);
    const [p] = await query<{ id: string }>("insert into products (title) values ('p') returning id");
    const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url, next_check_at) values ($1, $2, $3, now() - interval '1 minute') returning id", [p!.id, retailer, `https://${retailer}/${Math.random()}`]);
    if (tracked) await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, u!.id]);
    return l!.id;
  }
  const next = async (id: string) => (await query<{ next_check_at: Date }>('select next_check_at from listings where id = $1', [id]))[0]!.next_check_at.getTime();

  it('checks due tracked listings, one per retailer at a time, skipping untracked', async () => {
    await query('delete from listings');
    const a1 = await dueListing('a.test');
    const a2 = await dueListing('a.test');
    const b = await dueListing('b.test');
    const orphan = await dueListing('c.test', false);
    const seen: string[] = [];
    let active = 0;
    let peakA = 0;
    const check = async (id: string) => {
      seen.push(id);
      if (id === a1 || id === a2) {
        active++;
        peakA = Math.max(peakA, active);
        await new Promise((r) => setTimeout(r, 80));
        active--;
      }
    };
    await withWorker({ check, registry: {}, concurrency: 4 }, async () => seen.length >= 3 && (await next(a1)) > Date.now());
    expect(new Set(seen)).toEqual(new Set([a1, a2, b]));
    expect(peakA).toBe(1);
    expect(seen).not.toContain(orphan);
  });

  it('releases a leased listing on shutdown so it is retried', async () => {
    await query('delete from listings');
    const id = await dueListing('d.test');
    let started = false;
    const check = (_id: string, signal: AbortSignal) =>
      new Promise<void>((_res, rej) => {
        started = true;
        signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
      });
    await withWorker({ check, registry: {} }, async () => started);
    expect(await next(id)).toBeLessThanOrEqual(Date.now());
  });
});

describe('real process (worker/index.ts)', () => {
  async function run(kind: string, started: string, graceMs?: number) {
    await query('delete from jobs');
    await query('delete from listings');
    const id = await enqueue(kind);
    const child = spawn('node_modules/.bin/tsx', ['--conditions=react-server', 'worker/shutdown.fixture.ts'], {
      env: { ...process.env, ...(graceMs ? { WORKER_SHUTDOWN_GRACE_MS: String(graceMs) } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d));
    child.stderr.on('data', (d: Buffer) => (out += d));
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    try {
      await until(async () => out.includes(started), 20000);
      expect((await job(id))!.locked_at).not.toBeNull();
      child.kill('SIGTERM');
      const code = await Promise.race([exited, new Promise<'hung'>((r) => setTimeout(() => r('hung'), 8000))]);
      expect(code, out).toBe(0);
    } finally {
      child.kill('SIGKILL');
    }
    return (await job(id))!;
  }

  it('SIGTERM mid-job: clean exit 0, job unlocked and still queued', async () => {
    const j = await run('test.slow', 'slow:started');
    expect(j.locked_at).toBeNull();
    expect(j.attempts).toBe(0);
    expect(j.run_at.getTime()).toBeLessThanOrEqual(Date.now());
  }, 40000);

  it('SIGTERM with a handler that ignores the signal: still exits 0 after the grace', async () => {
    const j = await run('test.deaf', 'deaf:started', 300);
    expect(j.locked_at).toBeNull();
    expect(j.attempts).toBe(0);
  }, 40000);
});
