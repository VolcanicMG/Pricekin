import { safeFetchHop } from '@/lib/net/safeFetch';
import { extract } from './adapters';
import type { Extracted } from './adapters/types';
import { instanceCurrency } from './currency';
import { createPoliteFetch } from './politeFetch';

// politeFetch follows redirects itself, hop by hop (robots + host spacing per hop, R1 final URL)
const polite = createPoliteFetch(safeFetchHop);

/** Shared polite fetch for image downloads (same per-host spacing as page checks). */
export const politeImageFetch = polite;

/** Seams the track/check paths call out through; tests replace members. */
export const ingestDeps: {
  extract: (url: URL, signal: AbortSignal) => Promise<Extracted>;
} = {
  extract: async (url, signal) => extract(url, polite, signal, await instanceCurrency()),
};
