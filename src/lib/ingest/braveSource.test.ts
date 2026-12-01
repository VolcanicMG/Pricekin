import { afterAll, describe, expect, it } from 'vitest';
import { BRAVE_ENDPOINT, braveDeps, braveSource, parseBraveResponse } from './braveSource';

const KEY = 'brave-unit-key-SECRET';
const real = braveDeps.fetch;
afterAll(() => { braveDeps.fetch = real; });
const sig = new AbortController().signal;

describe('parseBraveResponse (strict, bounded, normalized)', () => {
  it('keeps only http(s) web results; description + extra_snippets become snippets; everything else ignored', () => {
    const json = {
      web: { results: [
        { url: 'https://a.test/p', title: 'x'.repeat(5000), description: 'd', extra_snippets: ['1', 2, '3', '4', '5', '6', '7'], thumbnail: { src: 'https://img' }, product: { price: '1.00' } },
        { url: 'javascript:alert(1)', title: 't' },
        { url: 'https://b.test/' + 'p'.repeat(3000) },
        { title: 'no url' },
        null,
        ...Array.from({ length: 30 }, (_, i) => ({ url: `https://c.test/${i}` })),
      ] },
    };
    const out = parseBraveResponse(json);
    expect(out[0]).toEqual({ url: 'https://a.test/p', title: 'x'.repeat(1000), snippets: ['d', '1', '3', '4', '5'] });
    expect(out.every((h) => /^https:/.test(h.url) && h.price === undefined)).toBe(true);
    expect(out.length).toBeLessThanOrEqual(20);
    expect(parseBraveResponse({ web: { results: 'nope' } })).toEqual([]);
    expect(parseBraveResponse(null)).toEqual([]);
  });
});

describe('braveSource', () => {
  it('calls only the fixed endpoint, key in the header only, redirect:error', async () => {
    const calls: { url: string; opts: { headers?: Record<string, string>; redirect?: string } }[] = [];
    braveDeps.fetch = (async (url: string, opts: { headers?: Record<string, string>; redirect?: string }) => {
      calls.push({ url, opts });
      return new Response(JSON.stringify({ web: { results: [{ url: 'https://a.test/p', title: 'T', description: '$1.00' }] } }));
    }) as typeof braveDeps.fetch;
    expect(await braveSource(KEY).search('site:a.test "x"', sig)).toEqual([{ url: 'https://a.test/p', title: 'T', snippets: ['$1.00'] }]);
    const u = new URL(calls[0]!.url);
    expect(u.origin + u.pathname).toBe(BRAVE_ENDPOINT);
    expect(u.searchParams.get('q')).toBe('site:a.test "x"');
    expect(calls[0]!.url).not.toContain(KEY);
    expect(calls[0]!.opts.headers).toMatchObject({ 'x-subscription-token': KEY });
    expect(calls[0]!.opts.redirect).toBe('error');
  });

  it('errors are generic: never the key, the query or the body', async () => {
    braveDeps.fetch = (async () => { throw new Error(`boom ${KEY}`); }) as typeof braveDeps.fetch;
    await expect(braveSource(KEY).search('q', sig)).rejects.toThrow(/^brave: request failed$/);
    braveDeps.fetch = (async () => new Response(`{"error":"${KEY}"}`, { status: 401 })) as typeof braveDeps.fetch;
    await expect(braveSource(KEY).search('q', sig)).rejects.toThrow(/^brave: HTTP 401$/);
    braveDeps.fetch = (async () => new Response(`not json ${KEY}`)) as typeof braveDeps.fetch;
    await expect(braveSource(KEY).search('q', sig)).rejects.toThrow(/^brave: bad response$/);
  });
});
