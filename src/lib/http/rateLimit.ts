import type { RateTier } from '@/lib/types';

/**
 * Takes one token from `tier`'s bucket for `key` (user id when signed in, else IP prefix; H2).
 * Throws `HttpError('rate_limited', 429)` with `Retry-After` when empty.
 * Day-0 stub: always allows. platform implements the buckets.
 */
export function take(tier: RateTier, key: string): void {
  void tier;
  void key;
}
