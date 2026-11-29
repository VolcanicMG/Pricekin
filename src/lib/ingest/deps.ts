import type { Extracted } from './adapters/types';

/** Seams the track/check paths call out through; tests replace members. */
export const ingestDeps: {
  extract: (url: URL, signal: AbortSignal) => Promise<Extracted>;
} = {
  extract: async () => {
    throw new Error('extract: not wired');
  },
};
