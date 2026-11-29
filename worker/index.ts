import { pool } from '@/lib/db';
import { runWorker } from './loop';

const ac = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => ac.abort());

// v0.5: call assertAppKey() from @/lib/crypto/secrets here once it exists.
await runWorker(ac.signal, { graceMs: Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || undefined });
await pool.end();
process.exit(0);
