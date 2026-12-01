import 'server-only';
import { isIP } from 'node:net';
import { Agent, buildConnector, fetch as undiciFetch, type Dispatcher } from 'undici';
import { createLookup, isGlobalOrLan, readCapped } from '@/lib/net/safeFetch';
import { HIT_LIMITS, type SearchHit, type SearchSource } from './searchMatch';

/** Compose default: the `searxng` service on the internal `search_net` network. */
export const DEFAULT_SEARXNG_URL = 'http://searxng:8080';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;

/**
 * `SEARXNG_URL` (operator env only, never admin-editable: SSRF), validated at worker startup: http(s), no credentials,
 * no query or fragment. Returns the base URL without a trailing slash.
 * @throws Error naming the variable (never echoing it, it could carry a secret).
 */
export function searxngBaseUrl(raw: string | undefined = process.env.SEARXNG_URL): string {
  const value = raw?.trim() || DEFAULT_SEARXNG_URL;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error('SEARXNG_URL must be an http(s) URL');
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) {
    throw new Error('SEARXNG_URL must be an http(s) URL without credentials, query or fragment');
  }
  return u.href.replace(/\/+$/, '');
}

/** Every engine failed or was suspended: an outage, not an empty answer. */
export class SearchUnavailable extends Error {
  constructor() {
    super('searxng: engines unavailable');
    this.name = 'SearchUnavailable';
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, HIT_LIMITS.text) : null);

/**
 * Strictly parses a SearXNG `format=json` response (`results[]`: `url`, `title`, `content`) into normalized hits.
 * Images, thumbnails, engine metadata and every other field are ignored.
 * @throws SearchUnavailable when there are no results and some engines were unresponsive (CAPTCHA, suspended, …).
 */
export function parseSearxngResponse(json: unknown): SearchHit[] {
  const o = json as { results?: unknown; unresponsive_engines?: unknown } | null;
  const results = o?.results;
  // nothing back because engines were blocked/suspended is an outage, not "no match" (the listing keeps its turn)
  if ((!Array.isArray(results) || !results.length) && Array.isArray(o?.unresponsive_engines) && o.unresponsive_engines.length) {
    throw new SearchUnavailable();
  }
  if (!Array.isArray(results)) return [];
  const out: SearchHit[] = [];
  for (const r of results.slice(0, HIT_LIMITS.results)) {
    const o = r as Record<string, unknown> | null;
    const url = typeof o?.url === 'string' && o.url.length <= HIT_LIMITS.url && /^https?:\/\/[^/]/i.test(o.url) ? o.url : null;
    if (!url) continue;
    const content = str(o!.content);
    out.push({ url, title: str(o!.title) ?? '', snippets: content ? [content] : [] });
  }
  return out;
}

const defaultPort = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : '80');

/**
 * v0.20 split deploy: the ONLY private-network allowance in the app. A dispatcher that connects solely to the exact
 * host and port of `SEARXNG_URL` (checked on every connection, so a redirect or rebinding can't move it elsewhere),
 * whose addresses may be global or LAN/loopback (`isGlobalOrLan`) but never link-local/metadata, unspecified or
 * v4-embedding v6 forms. safeFetch is unchanged.
 * @param base The validated `SEARXNG_URL`.
 */
export function searxngDispatcher(base: string): Dispatcher {
  const target = new URL(base);
  const host = target.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  const port = defaultPort(target);
  const connect = buildConnector({ lookup: createLookup(isGlobalOrLan) });
  return new Agent({
    connect: (opts, cb) => {
      const h = opts.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
      const p = String(opts.port || (opts.protocol === 'https:' ? 443 : 80));
      if (h !== host || p !== port || opts.protocol !== target.protocol) return cb(new Error('searxng: target not allowed'), null);
      if (isIP(h) && !isGlobalOrLan(h)) return cb(new Error('searxng: target not allowed'), null);
      connect(opts, cb);
    },
  });
}

const dispatchers = new Map<string, Dispatcher>();

/** Seam for tests: the HTTP call (undici fetch with the pinned dispatcher in production). */
export const searxngDeps: { fetch: (url: string, init: Parameters<typeof undiciFetch>[1]) => Promise<Response> } = {
  fetch: (url, init) => undiciFetch(url, init) as unknown as Promise<Response>,
};

/** GET one fixed path (no redirects, 10 s, 1 MB decoded); `SEARXNG_TOKEN` as a bearer when set; generic errors only. */
async function get(url: string, dispatcher: Dispatcher, signal: AbortSignal): Promise<{ status: number; text: string }> {
  const ac = new AbortController();
  const token = process.env.SEARXNG_TOKEN?.trim();
  try {
    const res = await searxngDeps.fetch(url, {
      dispatcher, redirect: 'error', signal: AbortSignal.any([signal, ac.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    const bytes = await readCapped(res as unknown as { body: AsyncIterable<Uint8Array> | null }, MAX_RESPONSE_BYTES, () => ac.abort());
    return { status: res.status, text: Buffer.from(bytes).toString('utf8') };
  } catch {
    throw new Error('searxng: request failed');
  }
}

/**
 * The operator's SearXNG as a `SearchSource` (v0.20 primary). The target is fixed by `SEARXNG_URL` (the bundled compose
 * service or a separate private server, so not safeFetch, which refuses private addresses by design): only `/search`
 * and the `/healthz` probe under it, through `searxngDispatcher`, `redirect:'error'`, 10 s, 1 MB.
 */
export function searxngSource(base: string = searxngBaseUrl()): SearchSource & { health(signal: AbortSignal): Promise<void> } {
  // one pooled Agent per target, reused across searches (the app builds a source per request)
  let dispatcher = dispatchers.get(base);
  if (!dispatcher) dispatchers.set(base, (dispatcher = searxngDispatcher(base)));
  return {
    name: 'searxng',
    async search(q, signal) {
      const p = new URLSearchParams({ q, format: 'json', safesearch: '1', language: 'en-US' });
      const r = await get(`${base}/search?${p}`, dispatcher, signal);
      if (r.status !== 200) throw new Error(`searxng: HTTP ${r.status}`);
      let json: unknown;
      try {
        json = JSON.parse(r.text);
      } catch {
        throw new Error('searxng: bad response');
      }
      return parseSearxngResponse(json);
    },
    async health(signal) {
      const r = await get(`${base}/healthz`, dispatcher, signal);
      if (r.status !== 200) throw new Error(`searxng: HTTP ${r.status}`);
    },
  };
}
