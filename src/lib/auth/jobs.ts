import type { JobHandlers } from '@/lib/types';
import { sweepJob } from './sweep';

/** Platform job handlers by `jobs.kind`. */
export const jobs: JobHandlers = { 'platform.sweep': sweepJob };
