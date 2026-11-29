import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import { api, concrete, has, resolve } from './api';

afterAll(() => pool.end());

describe('qa api helper', () => {
  it('resolves a real route and calls it in-process', async () => {
    expect(resolve('/api/health')?.file).toMatch(/api\/health\/route\.ts$/);
    expect(has('GET', '/api/health')).toBe(true);
    expect(has('POST', '/api/health')).toBe(false); // not missing(): REQUIRE_ALL_SUITES makes that always false
    const r = await api('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
  });

  it('fills dynamic segments', () => {
    expect(concrete('/api/items/[id]/grab', 'abc')).toBe('/api/items/abc/grab');
    expect(resolve('/api/nope')).toBeNull();
  });
});
