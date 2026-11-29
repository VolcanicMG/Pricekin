// Test-only entrypoint: registers slow handlers, then boots the real worker/index.ts.
import type { JobHandler } from '@/lib/types';
import { registry } from './registry';

const reg = registry as Record<string, JobHandler>;
// cooperative: stops when the signal aborts
reg['test.slow'] = (_p, signal) =>
  new Promise((_res, rej) => {
    console.log('slow:started');
    signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
  });
// ignores the signal entirely: exercises the shutdown grace + force release
reg['test.deaf'] = () =>
  new Promise(() => {
    console.log('deaf:started');
  });

await import('./index');
