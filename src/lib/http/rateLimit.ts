import type { PreTier, RateTier } from '@/lib/types';
import { HttpError } from './errors';

// ponytail: in-memory buckets, single process; move to Postgres/Redis if we ever run >1 Next process.

/** H2 tier sizes: `cap` tokens refilling evenly over `windowMs`. `ip` is the generous pre-session bucket. */
export const TIERS: Record<RateTier | PreTier, { cap: number; windowMs: number }> = {
  ip: { cap: 600, windowMs: 60_000 },
  auth: { cap: 10, windowMs: 5 * 60_000 },
  read: { cap: 120, windowMs: 60_000 },
  write: { cap: 30, windowMs: 60_000 },
  expensive: { cap: 20, windowMs: 3_600_000 },
};

const MAX_BUCKETS = 100_000;
// Map order = least recently used first (entries are re-inserted on every take).
const buckets = new Map<string, { tokens: number; at: number }>();

/** Drops buckets that have refilled (same as absent); then the oldest if still over the cap. */
function evict(now: number): void {
  for (const [k, b] of buckets) {
    const { cap, windowMs } = TIERS[k.slice(0, k.indexOf(':')) as RateTier | PreTier];
    if (b.tokens + ((now - b.at) * cap) / windowMs >= cap) buckets.delete(k);
  }
  for (const k of buckets.keys()) {
    if (buckets.size <= MAX_BUCKETS * 0.9) break;
    buckets.delete(k);
  }
}

/**
 * Takes one token from `tier`'s bucket for `key` (H2): `'ip'` is the cheap pre-session bucket keyed
 * by IP prefix; the others are keyed by user id when signed in, else IP prefix.
 * @throws HttpError 429 `rate_limited` with `Retry-After` (seconds until one token is back).
 */
export function take(tier: RateTier | PreTier, key: string): void {
  const { cap, windowMs } = TIERS[tier];
  const perMs = cap / windowMs;
  const k = `${tier}:${key}`;
  const now = Date.now();
  const b = buckets.get(k);
  const tokens = b ? Math.min(cap, b.tokens + (now - b.at) * perMs) : cap;
  if (tokens < 1) {
    throw new HttpError('rate_limited', 429, 'too many requests, slow down', { 'Retry-After': String(Math.max(1, Math.ceil((1 - tokens) / perMs / 1000))) });
  }
  buckets.delete(k);
  buckets.set(k, { tokens: tokens - 1, at: now });
  if (buckets.size > MAX_BUCKETS) evict(now);
}

/** Test-only: empty every bucket. */
export function __resetRateLimitsForTests(): void {
  buckets.clear();
}

/** Test/diagnostic: live bucket count. */
export const __bucketCount = (): number => buckets.size;
