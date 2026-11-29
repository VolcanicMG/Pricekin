import { assertAppKey } from '@/lib/crypto/secrets';
import { pool } from '@/lib/db';
import { runWorker } from './loop';

const ac = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => ac.abort());

// C2: a missing or malformed key stops the worker at boot, not mid-job.
assertAppKey();
await runWorker(ac.signal, { graceMs: Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || undefined });
await pool.end();
process.exit(0);
