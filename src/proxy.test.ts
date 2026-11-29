import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const run = () => proxy(new NextRequest('https://pricekin.test/items', { headers: { origin: 'https://evil.test' } }));

describe('proxy (H8)', () => {
  it('sets the full header set and no CORS headers', () => {
    const h = run().headers;
    expect(h.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains');
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('referrer-policy')).toBe('same-origin');
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(h.get('cache-control')).toBe('private, no-store');
    for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'interest-cohort', 'browsing-topics']) {
      expect(h.get('permissions-policy')).toContain(`${f}=()`);
    }
    expect([...h.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });

  it('sends the exact CSP with the nonce, and the nonce to the app as x-nonce', () => {
    const res = run();
    const nonce = res.headers.get('x-middleware-request-x-nonce');
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(res.headers.get('content-security-policy')).toBe(
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; ` +
        "font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; " +
        "form-action 'self'; frame-ancestors 'none'",
    );
  });

  it('uses a fresh nonce per request', () => {
    const nonces = new Set(Array.from({ length: 200 }, () => run().headers.get('x-middleware-request-x-nonce')));
    expect(nonces.size).toBe(200);
  });
});
