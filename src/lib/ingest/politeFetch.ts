import { setTimeout as delay } from 'node:timers/promises';
import type { SafeFetch } from '@/lib/types';
import { FETCH_CONCURRENCY, HOST_INTERVAL_MS, MAX_HTML_BYTES } from './caps';
import { BlockedError, GoneError } from './errors';

/** Options a polite fetch forwards to `safeFetch`. */
export type PoliteOpts = { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; maxBytes?: number; signal?: AbortSignal };
/** Rate-limited, robots-respecting fetch. Resolves only with 2xx; throws BlockedError/GoneError/Error otherwise. */
export type PoliteFetch = (url: string, opts?: PoliteOpts) => Promise<Response>;

type Rules = { allow: string[]; disallow: string[] };
type Robots = { rules: Rules | 'blocked'; expires: number };

const ROBOTS_TTL_MS = 24 * 3600_000;
// Robots group token we answer to; falls back to `*`.
const UA_TOKEN = 'pricekin';

/** Parses robots.txt into the Allow/Disallow lists of the best-matching group. */
export function parseRobots(text: string): Rules {
  const groups: { agents: string[]; rules: Rules }[] = [];
  let cur: { agents: string[]; rules: Rules } | null = null;
  let collecting = false;
  for (const raw of text.slice(0, 512 * 1024).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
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
      if (v) cur.rules[k].push(v);
    } else collecting = false;
  }
  const pick = groups.find((g) => g.agents.some((a) => a !== '*' && UA_TOKEN.includes(a))) ?? groups.find((g) => g.agents.includes('*'));
  return pick?.rules ?? { allow: [], disallow: [] };
}

/** Longest-match robots check with `*` and `$` wildcards; Allow wins ties. */
export function robotsAllows(rules: Rules, pathAndQuery: string): boolean {
  const matchLen = (p: string): number => {
    const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    return re.test(pathAndQuery) ? p.length : -1;
  };
  const a = Math.max(-1, ...rules.allow.map(matchLen));
  const d = Math.max(-1, ...rules.disallow.map(matchLen));
  return d < 0 || a >= d;
}

/**
 * Wraps `safeFetch` with robots.txt (cached 24 h; 404/410 = allow, 401/403 = blocked, other
 * failures fail closed), a per-host spacing, a global concurrency cap and AbortSignal support.
 * 403/429 -> BlockedError, 404/410 -> GoneError. Never retries around bot protection.
 * @param safe The platform's SSRF-safe fetch (injected so tests use fixtures).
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
    hostNext.set(host, at + interval);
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
    if (res.ok) return res;
    void res.body?.cancel().catch(() => {});
    const where = `${u.host}${u.pathname}`;
    if (res.status === 403 || res.status === 429) throw new BlockedError(`${res.status} from ${where}`);
    if (res.status === 404 || res.status === 410) throw new GoneError(`${res.status} from ${where}`);
    throw new Error(`HTTP ${res.status} from ${where}`);
  };

  const robotsFor = async (u: URL, signal?: AbortSignal): Promise<Rules | 'blocked'> => {
    const hit = robots.get(u.origin);
    if (hit && hit.expires > now()) return hit.rules;
    let rules: Rules | 'blocked';
    try {
      const res = await send(`${u.origin}/robots.txt`, { signal, maxBytes: 512 * 1024 });
      rules = parseRobots(await res.text());
    } catch (err) {
      if (err instanceof GoneError) rules = { allow: [], disallow: [] };
      else if (err instanceof BlockedError) rules = 'blocked';
      else throw err;
    }
    robots.set(u.origin, { rules, expires: now() + ROBOTS_TTL_MS });
    return rules;
  };

  return async (url, opts = {}) => {
    const u = new URL(url);
    const rules = await robotsFor(u, opts.signal);
    if (rules === 'blocked' || !robotsAllows(rules, u.pathname + u.search)) throw new BlockedError(`robots.txt disallows ${u.host}`);
    return send(url, { maxBytes: MAX_HTML_BYTES, ...opts });
  };
}
