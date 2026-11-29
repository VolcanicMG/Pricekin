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

type Bucket = { tokens: number; at: number };
type Store = { map: Map<string, Bucket>; max: number; lastSweep: number };
// User-id buckets live apart from IP-prefix ones, so an IP-key flood can't evict them (review #3).
// The IP store evicts least-recently-used when full (N1): dropping one only resets a prefix an attacker
// could rotate anyway, while refusing new prefixes would let a flood lock everyone out.
const users: Store = { map: new Map(), max: 200_000, lastSweep: 0 };
const ips: Store = { map: new Map(), max: 100_000, lastSweep: 0 };
const SWEEP_EVERY_MS = 1000;

/** IP-prefix keys look like `a.b.c.d/32`, `x:y::/64` or `unknown`; user ids are UUIDs. */
const isIpKey = (key: string) => key.includes('/') || key === 'unknown';

/** Drops only buckets that have fully refilled (equivalent to absent); at most once per second. */
function sweep(s: Store, now: number): void {
  if (now - s.lastSweep < SWEEP_EVERY_MS) return;
  s.lastSweep = now;
  for (const [k, b] of s.map) {
    const { cap, windowMs } = TIERS[k.slice(0, k.indexOf(':')) as RateTier | PreTier];
    if (b.tokens + ((now - b.at) * cap) / windowMs >= cap) s.map.delete(k);
  }
}

/**
 * Takes one token from `tier`'s bucket for `key` (H2): `'ip'` is the cheap pre-session bucket keyed
 * by IP prefix; the others are keyed by user id when signed in, else IP prefix. User buckets are never
 * dropped (a full user store refuses new keys); a full IP store drops its least recently used bucket.
 * @throws HttpError 429 `rate_limited` with `Retry-After` (seconds until one token is back).
 */
export function take(tier: RateTier | PreTier, key: string): void {
  const { cap, windowMs } = TIERS[tier];
  const perMs = cap / windowMs;
  const s = isIpKey(key) ? ips : users;
  const k = `${tier}:${key}`;
  const now = Date.now();
  const b = s.map.get(k);
  if (!b && s.map.size >= s.max) {
    sweep(s, now);
    if (s.map.size >= s.max) {
      if (s === users) throw new HttpError('rate_limited', 429, 'too many requests, slow down', { 'Retry-After': '1' });
      ips.map.delete(ips.map.keys().next().value!);
    }
  }
  const tokens = b ? Math.min(cap, b.tokens + (now - b.at) * perMs) : cap;
  if (tokens < 1) {
    throw new HttpError('rate_limited', 429, 'too many requests, slow down', { 'Retry-After': String(Math.max(1, Math.ceil((1 - tokens) / perMs / 1000))) });
  }
  s.map.delete(k); // re-insert so Map order is least-recently-used first
  s.map.set(k, { tokens: tokens - 1, at: now });
}

/** Test-only: empty every bucket. */
export function __resetRateLimitsForTests(): void {
  users.map.clear();
  ips.map.clear();
  users.lastSweep = ips.lastSweep = 0;
}

/** Test/diagnostic: live bucket count across both stores. */
export const __bucketCount = (): number => users.map.size + ips.map.size;
