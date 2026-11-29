import { safeFetch } from '@/lib/net/safeFetch';
import { extract } from './adapters';
import type { Extracted } from './adapters/types';
import { createPoliteFetch } from './politeFetch';

const polite = createPoliteFetch(safeFetch);

/** Seams the track/check paths call out through; tests replace members. */
export const ingestDeps: {
  extract: (url: URL, signal: AbortSignal) => Promise<Extracted>;
} = {
  extract: (url, signal) => extract(url, polite, signal),
};
