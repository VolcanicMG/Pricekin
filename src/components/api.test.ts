import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiFailure, errorText, lastAdmin, toCents } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('api()', () => {
  it('sends x-pricekin on mutations only (H5) and never caches', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await api('/api/x');
    await api('/api/x', { method: 'POST', body: { a: 1 } });
    const [get, post] = fetch.mock.calls.map((c) => (c as unknown as [string, RequestInit])[1]);
    expect(get!.headers).not.toHaveProperty('x-pricekin');
    expect(post!.headers).toMatchObject({ 'x-pricekin': '1', 'content-type': 'application/json' });
    expect(get!.cache).toBe('no-store');
  });

  it('surfaces the typed error code', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: { code: 'step_up_required', message: 'x' } }, { status: 403 }));
    const err = await api('/api/x', { method: 'PUT' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiFailure);
    expect((err as ApiFailure).code).toBe('step_up_required');
    expect(errorText(err)).toMatch(/password \(and code, if you use two-factor\)/);
  });
});

describe('toCents', () => {
  it.each([
    ['12.99', 1299],
    ['$1,000', 100000],
    ['0.5', 50],
    ['7', 700],
  ])('%s → %i', (s, c) => expect(toCents(s)).toBe(c));

  it.each(['', 'abc', '1.234', '1.2.3'])('rejects %j', (s) => expect(toCents(s)).toBeNull());
});

describe('lastAdmin', () => {
  it('maps 409 conflict to the last-admin message and passes other errors through', () => {
    expect(() => lastAdmin(new ApiFailure('conflict', 'x', 409))).toThrow(/last admin/);
    const other = new ApiFailure('not_found', 'x', 404);
    expect(() => lastAdmin(other)).toThrow(other);
    // v0.27: an owner refusal keeps the server's own reason
    const owner = new ApiFailure('conflict', 'the owner cannot delete their account', 409);
    expect(() => lastAdmin(owner)).toThrow(owner);
  });
});
