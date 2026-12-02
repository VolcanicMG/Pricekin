import { setTimeout as delay } from 'node:timers/promises';
import { SafeFetchError, vetUrl } from '@/lib/net/safeFetch';
import type { SafeFetch } from '@/lib/types';
import { FETCH_CONCURRENCY, HOST_INTERVAL_MS, MAX_HTML_BYTES } from './caps';
import { amazonHopRefused, isAmazonHost } from './cleanUrl';
import { BlockedError, GoneError, RobotCheckError } from './errors';

/** Options a polite fetch forwards to `safeFetch`. */
/** `amazon`: v0.22, set only by the Amazon adapter for its canonical `/dp/` URL; without it every Amazon hop is refused. */
export type PoliteOpts = { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; maxBytes?: number; signal?: AbortSignal; amazon?: boolean };
/** Rate-limited, robots-respecting fetch. Resolves only with 2xx (`res.url` = the URL after redirects); throws BlockedError/GoneError/Error otherwise. */
export type PoliteFetch = (url: string, opts?: PoliteOpts) => Promise<Response>;

type Rules = { allow: string[]; disallow: string[] };
type Robots = { rules: Rules | 'blocked'; expires: number };

const ROBOTS_TTL_MS = 24 * 3600_000;
const MAX_RULES = 2000;
const MAX_RULE_LEN = 512;
const MAX_LINE = 1024;
const MAP_CAP = 5000;
// Robots group token we answer to; falls back to `*`.
const UA_TOKEN = 'pricekin';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
/**
 * v0.21: standard request headers on every page/robots/image fetch (some stores wall requests without them). The UA
 * stays safeFetch's honest Pricekin string; nothing browser-like. Decoding happens before safeFetch's byte cap.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
  'accept-encoding': 'gzip, deflate, br',
};

/** Parses robots.txt into the Allow/Disallow lists of the best-matching group. */
export function parseRobots(text: string): Rules {
  const groups: { agents: string[]; rules: Rules }[] = [];
  let cur: { agents: string[]; rules: Rules } | null = null;
  let collecting = false;
  for (const raw of text.slice(0, 512 * 1024).split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE).replace(/#.*$/, '').trim();
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    if (k === 'user-agent') {
      if (!collecting || !cur) {
        cur = { agents: [], rules: { allow: [], disallow: [] } };
        groups.push(cur);
      }
      cur.agents.push(v.toLowerCase());
      collecting = true;
    } else if ((k === 'allow' || k === 'disallow') && cur) {
      collecting = false;
      if (v && v.length <= MAX_RULE_LEN && cur.rules[k].length < MAX_RULES) cur.rules[k].push(v);
    } else collecting = false;
  }
  const pick = groups.find((g) => g.agents.includes(UA_TOKEN)) ?? groups.find((g) => g.agents.includes('*'));
  return pick?.rules ?? { allow: [], disallow: [] };
}

/** The shared step budget for one robots decision ran out: treat the origin as blocked (fail closed). */
export class RobotsTooComplex extends Error {}
const ROBOTS_STEPS = 2_000_000;

/**
 * Linear glob match of a robots rule against a path: `*` = any run, trailing `$` anchors the end,
 * otherwise prefix match. Single backtrack point (last star), so no regex and no ReDoS.
 */
export function globMatch(rule: string, path: string, budget: { steps: number } = { steps: ROBOTS_STEPS }): boolean {
  const anchored = rule.endsWith('$');
  const p = anchored ? rule.slice(0, -1) : rule;
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  for (;;) {
    if (--budget.steps < 0) throw new RobotsTooComplex();
    if (j < p.length && p[j] === '*') {
      star = j++;
      mark = i;
    } else if (j === p.length && (!anchored || i === path.length)) {
      return true;
    } else if (j < p.length && i < path.length && p[j] === path[i]) {
      i++;
      j++;
    } else if (star >= 0 && mark < path.length) {
      mark++;
      i = mark;
      j = star + 1;
    } else return false;
  }
}

/** Longest-match robots check (Allow wins ties); rules are glob-matched in linear time. */
export function robotsAllows(rules: Rules, pathAndQuery: string, budget: { steps: number } = { steps: ROBOTS_STEPS }): boolean {
  const path = pathAndQuery.slice(0, 2048);
  const longest = (list: string[]) => list.reduce((m, r) => (r.length > m && globMatch(r, path, budget) ? r.length : m), -1);
  const a = longest(rules.allow);
  const d = longest(rules.disallow);
  return d < 0 || a >= d;
}

/**
 * v0.22 Amazon hop rule (pages and robots.txt). Amazon hosts are reachable only from a fetch the Amazon adapter started
 * (`amazon`), on the start host, and only on paths `allowed` accepts; a hop to `/errors/validateCaptcha` is the robot check.
 */
function guardAmazonHop(u: URL, start: URL, amazon: boolean | undefined, allowed: (u: URL) => boolean): void {
  if (!isAmazonHost(u.hostname)) return;
  if (amazon && u.pathname.startsWith('/errors/validateCaptcha')) throw new RobotCheckError();
  if (!amazon || u.hostname !== start.hostname || !allowed(u)) {
    throw new SafeFetchError('redirect', `${u.host} page not followed (only Amazon product pages are read, from their own URL)`);
  }
}

/** Evicts expired entries, then the oldest, so a map never exceeds MAP_CAP. */
function boundedSet<V>(m: Map<string, V>, k: string, v: V, expired: (v: V) => boolean): void {
  if (m.size >= MAP_CAP) {
    for (const [key, val] of m) if (expired(val)) m.delete(key);
    if (m.size >= MAP_CAP) m.delete(m.keys().next().value!);
  }
  m.set(k, v);
}

/**
 * Wraps `safeFetch` with robots.txt (cached 24 h; 404/410 = allow, 401/403 = blocked, other
 * failures fail closed), a per-host spacing, a global concurrency cap and AbortSignal support.
 * 403/429 -> BlockedError, 404/410 -> GoneError. Never retries around bot protection.
 * Redirects (≤3) are followed here, hop by hop: each hop is re-vetted (`vetUrl`: no https→http), robots-checked
 * and host-spaced, and the returned Response's `url` is the final hop.
 * @param safe The platform's SSRF-safe fetch, normally `safeFetchHop` (a following fetch also works; it just hides hops).
 */
export function createPoliteFetch(
  safe: SafeFetch,
  o: { hostIntervalMs?: number; concurrency?: number; now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
): PoliteFetch {
  const interval = o.hostIntervalMs ?? HOST_INTERVAL_MS;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  const hostNext = new Map<string, number>();
  const robots = new Map<string, Robots>();
  let active = 0;
  const waiters: (() => void)[] = [];
  const cap = o.concurrency ?? FETCH_CONCURRENCY;

  const slot = async (host: string, signal?: AbortSignal): Promise<void> => {
    const at = Math.max(now(), hostNext.get(host) ?? 0);
    boundedSet(hostNext, host, at + interval, (t) => t <= now());
    if (at > now()) await sleep(at - now(), signal);
    signal?.throwIfAborted();
  };
  const acquire = async (signal?: AbortSignal): Promise<void> => {
    while (active >= cap) {
      await new Promise<void>((res, rej) => {
        const w = () => res();
        waiters.push(w);
        signal?.addEventListener('abort', () => { waiters.splice(waiters.indexOf(w) >>> 0, 1); rej(signal.reason); }, { once: true });
      });
    }
    active++;
  };
  const release = () => {
    active--;
    waiters.shift()?.();
  };

  /** One slot + concurrency-limited request; classifies status. Error text never includes the query string. */
  const send = async (url: string, opts: PoliteOpts): Promise<Response> => {
    const u = new URL(url);
    await slot(u.host, opts.signal);
    await acquire(opts.signal);
    let res: Response;
    try {
      res = await safe(url, opts);
    } finally {
      release();
    }
    if (res.ok || (REDIRECTS.has(res.status) && res.headers.has('location'))) return res;
    void res.body?.cancel().catch(() => {});
    const where = `${u.host}${u.pathname}`;
    if (res.status === 401 || res.status === 403 || res.status === 429) throw new BlockedError(`${res.status} from ${where}`);
    if (res.status === 404 || res.status === 410) throw new GoneError(`${res.status} from ${where}`);
    throw new Error(`HTTP ${res.status} from ${where}`);
  };

  /** Follows ≤3 redirects via `send`, calling `before` on every hop first; sets `res.url` to the final hop. */
  const follow = async (start: URL, opts: PoliteOpts, before?: (u: URL) => Promise<void>): Promise<Response> => {
    let u = start;
    let { method, body } = opts;
    for (let hop = 0; ; hop++) {
      await before?.(u);
      const res = await send(u.href, { ...opts, method, body });
      const location = REDIRECTS.has(res.status) ? res.headers.get('location') : null;
      if (location === null) return Object.defineProperty(res, 'url', { value: u.href });
      void res.body?.cancel().catch(() => {});
      if (hop === MAX_REDIRECTS) throw new SafeFetchError('redirect', `too many redirects from ${u.host}${u.pathname}`);
      const next = vetUrl(location, u);
      if (res.status === 303 || (res.status <= 302 && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      u = next;
    }
  };

  const robotsFor = async (u: URL, signal?: AbortSignal, amazon?: boolean): Promise<Rules | 'blocked'> => {
    const hit = robots.get(u.origin);
    if (hit && hit.expires > now()) return hit.rules;
    let rules: Rules | 'blocked';
    try {
      const start = new URL('/robots.txt', u.origin);
      const res = await follow(start, { signal, maxBytes: 512 * 1024, headers: { ...PAGE_HEADERS } }, async (h) => guardAmazonHop(h, start, amazon, (x) => x.pathname === '/robots.txt'));
      rules = parseRobots(await res.text());
    } catch (err) {
      if (err instanceof GoneError) rules = { allow: [], disallow: [] };
      else if (err instanceof BlockedError) rules = 'blocked';
      else throw err;
    }
    boundedSet(robots, u.origin, { rules, expires: now() + ROBOTS_TTL_MS }, (r) => r.expires <= now());
    return rules;
  };

  /** Throws BlockedError unless robots.txt for this hop's origin allows its path. */
  const assertAllowed = async (u: URL, signal?: AbortSignal, amazon?: boolean): Promise<void> => {
    let rules: Rules | 'blocked';
    try {
      rules = await robotsFor(u, signal, amazon);
    } catch (err) {
      // a huge robots.txt is not the page being too large (v0.18 `unsupported` counts only the page)
      if (err instanceof SafeFetchError && err.reason === 'too_large') throw new Error(`robots.txt too large for ${u.host}`);
      throw err;
    }
    let allowed = false;
    if (rules !== 'blocked') {
      try {
        allowed = robotsAllows(rules, u.pathname + u.search);
      } catch (err) {
        if (!(err instanceof RobotsTooComplex)) throw err;
        // pathological robots.txt: block the origin for the cache period
        boundedSet(robots, u.origin, { rules: 'blocked', expires: now() + ROBOTS_TTL_MS }, (r) => r.expires <= now());
      }
    }
    if (!allowed) throw new BlockedError(`robots.txt disallows ${u.host}`);
  };

  return (url, { amazon, ...opts } = {}) => {
    const start = new URL(url);
    return follow(start, { maxBytes: MAX_HTML_BYTES, ...opts, headers: { ...PAGE_HEADERS, ...opts.headers } }, async (u) => {
      // v0.22: Amazon only from the adapter's own /dp/<ASIN> fetch, same host, on every hop
      guardAmazonHop(u, start, amazon, (x) => !amazonHopRefused(x));
      await assertAllowed(u, opts.signal, amazon);
    });
  };
}
