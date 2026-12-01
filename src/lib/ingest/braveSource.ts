import 'server-only';
import { safeFetch } from '@/lib/net/safeFetch';
import { HIT_LIMITS, type SearchHit, type SearchSource } from './searchMatch';

/** The only endpoint the Brave key is ever sent to (fixed, never configurable; safeFetch also pins the credential host, S1b). */
export const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const MAX_RESPONSE_BYTES = 512 * 1024;

const str = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, HIT_LIMITS.text) : null);

/**
 * Strictly parses a Brave web-search response into normalized hits. Uses only Brave's documented `web.results[]`
 * fields `url`, `title`, `description`, `extra_snippets`; images, thumbnails, profiles and everything else are ignored.
 * @param json The decoded response body.
 * @returns ≤20 hits with http(s) URLs (no structured price: Brave documents none for web results).
 */
export function parseBraveResponse(json: unknown): SearchHit[] {
  const results = (json as { web?: { results?: unknown } } | null)?.web?.results;
  if (!Array.isArray(results)) return [];
  const out: SearchHit[] = [];
  for (const r of results.slice(0, HIT_LIMITS.results)) {
    const o = r as Record<string, unknown> | null;
    const url = typeof o?.url === 'string' && o.url.length <= HIT_LIMITS.url && /^https?:\/\//i.test(o.url) ? o.url : null;
    if (!url) continue;
    const extra = Array.isArray(o!.extra_snippets) ? o!.extra_snippets.slice(0, HIT_LIMITS.snippets - 1).map(str).filter((s): s is string => s !== null) : [];
    const desc = str(o!.description);
    out.push({ url, title: str(o!.title) ?? '', snippets: desc ? [desc, ...extra] : extra });
  }
  return out;
}

/** Seam for tests: the HTTP call. */
export const braveDeps: { fetch: typeof safeFetch } = { fetch: safeFetch };

/**
 * Brave Search as a `SearchSource`. The key rides only the `X-Subscription-Token` header to the fixed endpoint, with
 * `redirect:'error'`; failures throw generic messages (never the key or the query string).
 * @param key The decrypted `brave_key` (in-process only, C4).
 */
export function braveSource(key: string): SearchSource {
  return {
    name: 'brave',
    async search(q, signal) {
      const url = new URL(BRAVE_ENDPOINT);
      url.search = new URLSearchParams({ q, count: '10', extra_snippets: 'true', text_decorations: 'false', result_filter: 'web' }).toString();
      let res: Response;
      try {
        res = await braveDeps.fetch(url.href, {
          headers: { 'x-subscription-token': key, accept: 'application/json' },
          redirect: 'error', timeoutMs: 10_000, maxBytes: MAX_RESPONSE_BYTES, signal,
        });
      } catch {
        throw new Error('brave: request failed');
      }
      if (res.status !== 200) throw new Error(`brave: HTTP ${res.status}`);
      try {
        return parseBraveResponse(JSON.parse(await res.text()));
      } catch {
        throw new Error('brave: bad response');
      }
    },
  };
}
