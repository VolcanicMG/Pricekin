import { describe, expect, it } from 'vitest';
import { SafeFetchError } from '@/lib/net/safeFetch';
import { PageTooLargeError } from './errors';
import { jsonld } from './adapters/jsonld';
import type { SafeFetch } from '@/lib/types';
import { BlockedError, GoneError, RobotCheckError } from './errors';
import { createPoliteFetch, PAGE_HEADERS, parseRobots, robotsAllows } from './politeFetch';
import { readFileSync } from 'node:fs';

const robots = readFileSync(new URL('./adapters/fixtures/robots-disallow.txt', import.meta.url), 'utf8');

/** A fake safeFetch backed by a path map; records calls. */
function fake(routes: Record<string, { status?: number; body?: string }>) {
  const calls: string[] = [];
  const safe: SafeFetch = async (url) => {
    calls.push(url);
    const r = routes[url] ?? { status: 404, body: 'nf' };
    return new Response(r.body ?? '', { status: r.status ?? 200 });
  };
  return { safe, calls };
}

describe('robots parsing', () => {
  it('uses the * group and longest match, Allow wins ties', () => {
    const r = parseRobots(robots);
    expect(robotsAllows(r, '/p/widget')).toBe(true);
    expect(robotsAllows(r, '/cart/add')).toBe(false);
    expect(robotsAllows(r, '/private/x')).toBe(false);
    expect(robotsAllows(r, '/private/ok')).toBe(true);
    expect(robotsAllows(r, '/private/ok2')).toBe(false);
  });
});

describe('createPoliteFetch', () => {
  const opts = { hostIntervalMs: 0 };

  it('v0.22: Amazon is reached only from the adapter\'s own /dp/ fetch (amazon: true), same host, product paths only', async () => {
    const calls: { url: string; amazon?: unknown }[] = [];
    const routes: Record<string, string> = {
      'https://shop.test/to-cart': 'https://www.amazon.com/gp/cart/view.html',
      'https://shop.test/to-dp': 'https://www.amazon.com/Sony/dp/B09XS7JWHH?th=1&tag=x-20',
      'https://www.amazon.com/dp/B0SIGNIN01': 'https://www.amazon.com/ap/signin?openid=x',
      'https://www.amazon.com.au/dp/B0AU000001': 'https://www.amazon.com/dp/B0AU000001',
      'https://www.amazon.de/dp/B0DE000001': 'https://www.amazon.fr/dp/B0DE000001',
      'https://www.amazon.com/dp/B0CAPTCHA1': 'https://www.amazon.com/errors/validateCaptcha?amzn=x',
      'https://shop.test/to-jp': 'https://www.amazon.co.jp/dp/B09XS7JWHH',
      'https://shop.test/to-short': 'https://amzn.to/3abc',
    };
    const spy: SafeFetch = async (url, o) => {
      calls.push({ url, amazon: (o as Record<string, unknown> | undefined)?.amazon });
      if (routes[url]) return new Response('', { status: 302, headers: { location: routes[url]! } });
      return new Response(url.endsWith('/robots.txt') ? '' : 'page', { status: url.endsWith('/robots.txt') ? 404 : 200 });
    };
    const f = createPoliteFetch(spy, opts);
    const refused = /only Amazon product pages are read/;
    // without the adapter's flag (checkProductUrl of a third-party page, images, ...) no Amazon hop is ever requested
    for (const start of ['https://shop.test/to-dp', 'https://shop.test/to-cart', 'https://shop.test/to-jp', 'https://shop.test/to-short', 'https://www.amazon.com/dp/B09XS7JWHH']) {
      await expect(f(start)).rejects.toThrow(refused);
    }
    expect(calls.filter((c) => /amazon|amzn/.test(c.url))).toEqual([]);
    // with it: non-product paths, other hosts and cross-store hops are refused before they're requested
    for (const start of ['https://www.amazon.com/s?k=sony', 'https://www.amazon.com/dp/shipping/B09XS7JWHH', 'https://www.amazon.com/dp/B0SIGNIN01', 'https://www.amazon.com.au/dp/B0AU000001', 'https://www.amazon.de/dp/B0DE000001', 'https://shop.test/to-dp']) {
      await expect(f(start, { amazon: true })).rejects.toThrow(refused);
    }
    expect(calls.map((c) => c.url).filter((u) => /signin|amazon\.com\/dp\/B0AU|amazon\.fr|\/s\?|shipping|Sony/.test(u))).toEqual([]);
    // a hop to the CAPTCHA is the robot check, not a redirect error
    await expect(f('https://www.amazon.com/dp/B0CAPTCHA1', { amazon: true })).rejects.toBeInstanceOf(RobotCheckError);
    // the flag never reaches safeFetch; the product page itself loads
    expect((await f('https://www.amazon.com/dp/B09XS7JWHH', { amazon: true })).url).toBe('https://www.amazon.com/dp/B09XS7JWHH');
    expect(calls.every((c) => c.amazon === undefined)).toBe(true);
  });

  it('v0.22: robots.txt redirect hops follow the Amazon rule too', async () => {
    const calls: string[] = [];
    const spy: SafeFetch = async (url) => {
      calls.push(url);
      if (url === 'https://shop.test/robots.txt') return new Response('', { status: 302, headers: { location: 'https://www.amazon.com/robots.txt' } });
      if (url === 'https://www.amazon.com/robots.txt') return new Response('', { status: 302, headers: { location: 'https://www.amazon.com/gp/help' } });
      return new Response('page');
    };
    const f = createPoliteFetch(spy, opts);
    await expect(f('https://shop.test/p')).rejects.toThrow(/only Amazon product pages are read/);
    expect(calls).toEqual(['https://shop.test/robots.txt']);
    await expect(f('https://www.amazon.com/dp/B09XS7JWHH', { amazon: true })).rejects.toThrow(/only Amazon product pages are read/);
    expect(calls).not.toContain('https://www.amazon.com/gp/help');
  });

  it('v0.21: sends standard Accept / Accept-Language / Accept-Encoding on robots and page requests, never a UA', async () => {
    const sent: (Record<string, string> | undefined)[] = [];
    const safe: SafeFetch = async (url, o) => {
      sent.push(o?.headers);
      return new Response(url.endsWith('/robots.txt') ? '' : 'ok');
    };
    await createPoliteFetch(safe, opts)('https://h.test/p');
    expect(sent).toHaveLength(2);
    for (const h of sent) {
      expect(h).toEqual({
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        'accept-encoding': 'gzip, deflate, br',
      });
    }
    expect(Object.keys(PAGE_HEADERS).some((k) => k.toLowerCase() === 'user-agent')).toBe(false);
  });

  it('treats missing robots.txt (404) as allow and 403 as blocked', async () => {
    const a = fake({ 'https://a.test/p': { body: 'ok' } });
    expect(await (await createPoliteFetch(a.safe, opts)('https://a.test/p')).text()).toBe('ok');
    const b = fake({ 'https://b.test/robots.txt': { status: 403 }, 'https://b.test/p': { body: 'ok' } });
    await expect(createPoliteFetch(b.safe, opts)('https://b.test/p')).rejects.toBeInstanceOf(BlockedError);
    expect(b.calls).not.toContain('https://b.test/p');
  });

  it('fails closed on a robots.txt server error', async () => {
    const c = fake({ 'https://c.test/robots.txt': { status: 503 }, 'https://c.test/p': {} });
    await expect(createPoliteFetch(c.safe, opts)('https://c.test/p')).rejects.toThrow(/HTTP 503/);
  });

  it('honours Disallow and caches robots', async () => {
    const d = fake({ 'https://d.test/robots.txt': { body: robots }, 'https://d.test/p': { body: 'x' } });
    const f = createPoliteFetch(d.safe, { hostIntervalMs: 0 });
    await expect(f('https://d.test/cart/1')).rejects.toBeInstanceOf(BlockedError);
    await f('https://d.test/p');
    await f('https://d.test/p');
    expect(d.calls.filter((u) => u.endsWith('robots.txt'))).toHaveLength(1);
  });

  it('L2-15: maps 401/403/429 to blocked and 404/410 to gone, without leaking query strings', async () => {
    const e = fake({
      'https://e.test/a?apiKey=SECRET': { status: 429 },
      'https://e.test/b?apiKey=SECRET': { status: 410 },
      'https://e.test/c': { status: 401 },
    });
    const f = createPoliteFetch(e.safe, { hostIntervalMs: 0 });
    const err = await f('https://e.test/a?apiKey=SECRET').catch((x: Error) => x);
    expect(err).toBeInstanceOf(BlockedError);
    expect(String((err as Error).message)).not.toContain('SECRET');
    await expect(f('https://e.test/b?apiKey=SECRET')).rejects.toBeInstanceOf(GoneError);
    await expect(f('https://e.test/c')).rejects.toBeInstanceOf(BlockedError);
  });

  it('spaces requests to one host by the interval, but not across hosts', async () => {
    const sleeps: number[] = [];
    let t = 0;
    const g = fake({});
    const f = createPoliteFetch(g.safe, {
      hostIntervalMs: 5000,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    await f('https://g.test/x').catch(() => {}); // robots (slot 0) then the page (slot 5000)
    expect(sleeps).toEqual([5000]);
    await f('https://h.test/x').catch(() => {});
    expect(sleeps).toEqual([5000, 5000]); // h.test: robots free, page waits 5 s
  });

  it('R1/H12: follows redirects hop by hop: robots + host spacing per hop, res.url is the final hop', async () => {
    const sleeps: number[] = [];
    let t = 0;
    const calls: string[] = [];
    const safe: SafeFetch = async (url) => {
      calls.push(url);
      if (url === 'https://short.test/x') return new Response(null, { status: 302, headers: { location: 'https://store.test/p?id=1' } });
      if (url === 'https://store.test/robots.txt') return new Response('User-agent: *\nDisallow: /blocked\n');
      if (url === 'https://short.test/b') return new Response(null, { status: 301, headers: { location: 'https://store.test/blocked' } });
      if (url === 'https://store.test/p?id=1') return new Response('page');
      return new Response('', { status: 404 });
    };
    const f = createPoliteFetch(safe, { hostIntervalMs: 5000, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
    const res = await f('https://short.test/x');
    expect(await res.text()).toBe('page');
    expect(res.url).toBe('https://store.test/p?id=1');
    expect(calls).toEqual(['https://short.test/robots.txt', 'https://short.test/x', 'https://store.test/robots.txt', 'https://store.test/p?id=1']);
    expect(sleeps).toEqual([5000, 5000]); // each host: robots, then a spaced request
    // a hop robots.txt disallows is never fetched
    await expect(f('https://short.test/b')).rejects.toBeInstanceOf(BlockedError);
    expect(calls).not.toContain('https://store.test/blocked');
  });

  it('R1: redirect hops are re-vetted (no https→http, no private targets) and capped at 3', async () => {
    const hop = (loc: string): SafeFetch => async (url) =>
      url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response(null, { status: 302, headers: { location: loc } });
    await expect(createPoliteFetch(hop('http://k.test/p'), opts)('https://k.test/p')).rejects.toThrow(/https→http/);
    await expect(createPoliteFetch(hop('https://10.0.0.1/'), opts)('https://k.test/p')).rejects.toMatchObject({ name: 'UnsafeTargetError' });
    await expect(createPoliteFetch(hop('/again'), opts)('https://k.test/p')).rejects.toThrow(/too many redirects/);
  });

  it('caps concurrency', async () => {
    let active = 0;
    let peak = 0;
    const safe: SafeFetch = async (url) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return new Response(url.endsWith('robots.txt') ? '' : 'ok', { status: url.endsWith('robots.txt') ? 404 : 200 });
    };
    const f = createPoliteFetch(safe, { hostIntervalMs: 0, concurrency: 2 });
    await Promise.all(Array.from({ length: 8 }, (_, i) => f(`https://i${i}.test/x`)));
    expect(peak).toBe(2);
  });

  it('aborts while waiting for a slot', async () => {
    const ac = new AbortController();
    const h = fake({});
    let t = 0;
    let first = true;
    const f = createPoliteFetch(h.safe, {
      hostIntervalMs: 60_000,
      now: () => t,
      sleep: (ms, signal) =>
        new Promise<void>((res, rej) => {
          if (first) {
            first = false;
            t += ms;
            res();
          } else if (signal?.aborted) rej(signal.reason);
          else signal?.addEventListener('abort', () => rej(signal.reason), { once: true });
        }),
    });
    await f('https://j.test/x').catch(() => {});
    const p = f('https://j.test/y', { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toThrow();
  });
});

describe('v0.18 too large: only the product page itself', () => {
  const huge = (big: string) => (async (url: string) => {
    if (url === big) throw new SafeFetchError('too_large', 'body exceeds 2097152 bytes');
    return new Response('', { status: 404 });
  }) as SafeFetch;

  it('a huge robots.txt is a plain error, never a SafeFetchError too_large or PageTooLargeError', async () => {
    const f = createPoliteFetch(huge('https://r.test/robots.txt'), { hostIntervalMs: 0 });
    const err = await jsonld.extract(new URL('https://r.test/p'), f, new AbortController().signal, 'USD').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SafeFetchError);
    expect(err).not.toBeInstanceOf(PageTooLargeError);
  });

  it('the product page body over the cap is PageTooLargeError', async () => {
    const f = createPoliteFetch(huge('https://q.test/p'), { hostIntervalMs: 0 });
    await expect(jsonld.extract(new URL('https://q.test/p'), f, new AbortController().signal, 'USD')).rejects.toBeInstanceOf(PageTooLargeError);
  });
});
