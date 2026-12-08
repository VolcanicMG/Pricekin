import { writeFileSync } from 'node:fs';
import { assertAppKey } from '@/lib/crypto/secrets';
import { pool } from '@/lib/db';
import { runWorker } from './loop';

/** Touched every loop pass; the Compose healthcheck fails when it is older than 2 minutes. */
const HEARTBEAT = '/tmp/pricekin-worker.alive';
// A pass takes ~2 s even when busy, so 5 minutes without one means the loop is wedged (e.g. a hung DB call).
const STALL_MS = 5 * 60_000;

const ac = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => ac.abort());

// C2: a missing or malformed key stops the worker at boot, not mid-job.
assertAppKey();

let lastTick = Date.now();
// Exiting lets the restart policy (Compose) or run.sh (Podstead) bring up a fresh worker.
setInterval(() => {
  if (Date.now() - lastTick < STALL_MS) return;
  console.error(JSON.stringify({ msg: 'worker loop stalled, exiting', stalledMs: Date.now() - lastTick }));
  process.exit(1);
}, 30_000).unref();

await runWorker(ac.signal, {
  graceMs: Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || undefined,
  onTick: () => {
    lastTick = Date.now();
    try {
      writeFileSync(HEARTBEAT, '');
    } catch {
      // an unwritable /tmp only costs the Compose healthcheck, never the worker
    }
  },
});
await pool.end();
process.exit(0);
