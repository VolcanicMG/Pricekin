import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { safeFetch } from '@/lib/net/safeFetch';
import { DEFAULT_SEARXNG_URL, parseSearxngResponse, SearchUnavailable, searxngBaseUrl, searxngDeps, searxngSource } from './searxngSource';

const real = searxngDeps.fetch;
afterAll(() => { searxngDeps.fetch = real; });
const sig = new AbortController().signal;

describe('searxngBaseUrl (SEARXNG_URL, validated at worker startup)', () => {
  it('defaults to the compose service; strips a trailing slash', () => {
    expect(searxngBaseUrl(undefined)).toBe(DEFAULT_SEARXNG_URL);
    expect(searxngBaseUrl('  ')).toBe(DEFAULT_SEARXNG_URL);
    expect(searxngBaseUrl('http://127.0.0.1:8888/')).toBe('http://127.0.0.1:8888');
    expect(searxngBaseUrl('https://search.internal/searx/')).toBe('https://search.internal/searx');
  });
  it.each(['ftp://searxng:8080', 'file:///etc/passwd', 'http://user:pw@searxng:8080', 'http://searxng:8080/?token=x', 'http://searxng:8080/#x', 'not a url', 'javascript:alert(1)'])(
    'refuses %s without echoing it', (raw) => {
      expect(() => searxngBaseUrl(raw)).toThrow(/^SEARXNG_URL must be/);
      try { searxngBaseUrl(raw); } catch (e) { expect((e as Error).message).not.toContain('pw'); }
    });
});

describe('parseSearxngResponse (strict, bounded, normalized)', () => {
  it('maps url/title/content; drops broken, non-http and oversized URLs; ignores everything else', () => {
    const out = parseSearxngResponse({
      results: [
        { url: 'https://www.walmart.com/ip/x/1', title: 'T', content: 'Now $5.00', engines: ['bing'], img_src: 'https://img', thumbnail: 'x' },
        { url: 'http:///go/v1/AXhM', title: 'broken engine redirect', content: '$1' },
        { url: 'javascript:alert(1)', title: 'x' },
        { url: 'https://a.test/' + 'p'.repeat(3000) },
        { url: 'https://b.test/', title: 'y'.repeat(5000), content: 7 },
        ...Array.from({ length: 30 }, (_, i) => ({ url: `https://c.test/${i}` })),
      ],
      infoboxes: [{ content: '$0.01' }],
    });
    expect(out[0]).toEqual({ url: 'https://www.walmart.com/ip/x/1', title: 'T', snippets: ['Now $5.00'] });
    expect(out[1]).toEqual({ url: 'https://b.test/', title: 'y'.repeat(1000), snippets: [] });
    expect(out.length).toBeLessThanOrEqual(20);
    expect(parseSearxngResponse({ results: {} })).toEqual([]);
    expect(parseSearxngResponse({ results: [], unresponsive_engines: [] })).toEqual([]);
  });
  it('no results while engines were unresponsive is an outage, not "no match" (review M1)', () => {
    expect(() => parseSearxngResponse({ results: [], unresponsive_engines: [['google', 'CAPTCHA']] })).toThrow(SearchUnavailable);
    expect(parseSearxngResponse({ results: [{ url: 'https://a.test/p', title: 'T' }], unresponsive_engines: [['google', 'CAPTCHA']] })).toHaveLength(1);
    expect(parseSearxngResponse('nope')).toEqual([]);
  });
});

describe('searxngSource', () => {
  it('GETs /search?format=json on the fixed base with redirect:error; health hits /healthz', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    searxngDeps.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(url.includes('/healthz') ? 'OK' : JSON.stringify({ results: [{ url: 'https://a.test/p', title: 'T', content: '$2.00' }] }));
    }) as typeof searxngDeps.fetch;
    const s = searxngSource('http://searxng:8080');
    expect(await s.search('site:a.test "x"', sig)).toEqual([{ url: 'https://a.test/p', title: 'T', snippets: ['$2.00'] }]);
    await s.health(sig);
    const u = new URL(calls[0]!.url);
    expect(u.origin + u.pathname).toBe('http://searxng:8080/search');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ q: 'site:a.test "x"', format: 'json' });
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[1]!.url).toBe('http://searxng:8080/healthz');
  });
  it('v0.21: one pooled dispatcher per base URL, reused across sources', async () => {
    const seen: unknown[] = [];
    searxngDeps.fetch = (async (_url: string, init: { dispatcher?: unknown }) => { seen.push(init.dispatcher); return new Response('{"results":[]}'); }) as typeof searxngDeps.fetch;
    await searxngSource('http://searxng:8080').search('a', sig);
    await searxngSource('http://searxng:8080').search('b', sig);
    await searxngSource('http://other-searxng:8080').search('c', sig);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[0]);
  });
  it('generic errors; oversized bodies refused', async () => {
    searxngDeps.fetch = (async () => { throw new Error('ECONNREFUSED 10.0.0.5'); }) as typeof searxngDeps.fetch;
    await expect(searxngSource('http://searxng:8080').search('q', sig)).rejects.toThrow(/^searxng: request failed$/);
    searxngDeps.fetch = (async () => new Response('x', { status: 429 })) as typeof searxngDeps.fetch;
    await expect(searxngSource('http://searxng:8080').search('q', sig)).rejects.toThrow(/^searxng: HTTP 429$/);
    searxngDeps.fetch = (async () => new Response('<html>')) as typeof searxngDeps.fetch;
    await expect(searxngSource('http://searxng:8080').search('q', sig)).rejects.toThrow(/^searxng: bad response$/);
    searxngDeps.fetch = (async () => new Response('x'.repeat(1024 * 1024 + 10))) as typeof searxngDeps.fetch;
    await expect(searxngSource('http://searxng:8080').search('q', sig)).rejects.toThrow(/^searxng: request failed$/);
  });
});

describe('split deploy: the private-network allowance is SEARXNG_URL only', () => {
  const servers: Server[] = [];
  afterAll(async () => { for (const s of servers) await new Promise((r) => s.close(r)); });
  const serve = async (handler: (req: IncomingMessage, res: import('node:http').ServerResponse) => void) => {
    const srv = createServer(handler);
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  };
  const seen: { path: string; auth?: string }[] = [];
  const json = (req: IncomingMessage, res: import('node:http').ServerResponse) => {
    seen.push({ path: req.url!, auth: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ results: [{ url: 'https://www.target.com/p/x/-/A-1', title: 'X', content: '$5.00' }] }));
  };

  it('a private (loopback/LAN) SEARXNG_URL is reachable for search, with SEARXNG_TOKEN as a bearer', async () => {
    searxngDeps.fetch = real;
    const base = await serve(json);
    process.env.SEARXNG_TOKEN = 'tok-123';
    try {
      expect(await searxngSource(base).search('site:target.com "x"', sig)).toEqual([{ url: 'https://www.target.com/p/x/-/A-1', title: 'X', snippets: ['$5.00'] }]);
    } finally {
      delete process.env.SEARXNG_TOKEN;
    }
    expect(seen.at(-1)).toMatchObject({ auth: 'Bearer tok-123' });
    expect(seen.at(-1)!.path).toMatch(/^\/search\?q=/);
  });

  it('any other private target is still refused: safeFetch, and the SearXNG dispatcher for another host/port', async () => {
    searxngDeps.fetch = real;
    const base = await serve(json);
    const other = await serve(json);
    await expect(safeFetch(`${base}/search?q=x&format=json`)).rejects.toThrow();
    // the searxng client pinned to `base` can't be pointed at `other` (same host, different port)
    const pinned = searxngSource(base);
    searxngDeps.fetch = (url, init) => real(url.replace(base, other), init);
    await expect(pinned.search('x', sig)).rejects.toThrow(/^searxng: request failed$/);
    searxngDeps.fetch = (url, init) => real(url.replace(base, 'http://169.254.169.254'), init);
    await expect(pinned.search('x', sig)).rejects.toThrow(/^searxng: request failed$/);
  });

  it('a redirect is refused (even to the same server)', async () => {
    searxngDeps.fetch = real;
    const base = await serve((req, res) => {
      if (req.url!.startsWith('/search')) { res.statusCode = 302; res.setHeader('location', '/elsewhere'); res.end(); return; }
      json(req, res);
    });
    await expect(searxngSource(base).search('x', sig)).rejects.toThrow(/^searxng: request failed$/);
  });
});
