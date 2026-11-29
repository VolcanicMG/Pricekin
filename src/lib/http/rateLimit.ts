import type { PreTier, RateTier } from '@/lib/types';

/**
 * Takes one token from `tier`'s bucket for `key` (H2): `'ip'` is the cheap pre-session bucket keyed
 * by IP prefix; the others are keyed by user id when signed in, else IP prefix.
 * Throws `HttpError('rate_limited', 429)` with `Retry-After` when empty.
 * Day-0 stub: always allows. platform implements the buckets.
 */
export function take(tier: RateTier | PreTier, key: string): void {
  void tier;
  void key;
}
