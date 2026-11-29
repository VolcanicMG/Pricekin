// H5: every mutation on every API route needs Origin == APP_ORIGIN (never Host) and `x-pricekin: 1`.
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '@/lib/db';
import { ORIGIN, absent, api, apiRouteFiles, concrete, exportedMethods, patternOf, user } from '../helpers/api';

afterAll(() => pool.end());

const BAD: [string, Record<string, string>][] = [
  ['no Origin', { 'x-pricekin': '1' }],
  ['foreign Origin', { origin: 'https://evil.example', 'x-pricekin': '1' }],
  ['Origin matching a spoofed Host', { origin: 'https://evil.example', host: 'evil.example', 'x-pricekin': '1' }],
  ['Origin "null"', { origin: 'null', 'x-pricekin': '1' }],
  ['missing x-pricekin', { origin: ORIGIN }],
  ['x-pricekin: 0', { origin: ORIGIN, 'x-pricekin': '0' }],
  ['APP_ORIGIN with trailing slash', { origin: `${ORIGIN}/`, 'x-pricekin': '1' }],
];

describe('H5 CSRF on every mutation', () => {
  const targets = apiRouteFiles().flatMap((f) =>
    exportedMethods(f)
      .filter((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m))
      .map((m) => [m, concrete(patternOf(f))] as const),
  );

  it('at least the scaffold routes are discovered', () => {
    expect(apiRouteFiles().length).toBeGreaterThan(0);
  });

  it.skipIf(absent(targets.length === 0))('every mutating handler rejects each forged request with 403 csrf, signed in or not', async () => {
    const u = await user({ role: 'admin', stepUp: true });
    const bad: string[] = [];
    for (const [m, path] of targets)
      for (const [why, headers] of BAD)
        for (const as of [u, null]) {
          const r = await api(m, path, { as, csrf: false, headers, body: {} });
          if (r.status !== 403 || r.json?.error?.code !== 'csrf') bad.push(`${m} ${path} (${why}, ${as ? 'session' : 'anon'}): ${r.status} ${r.text.slice(0, 80)}`);
        }
    expect(bad).toEqual([]);
  });

  it('logout is POST-only (H4)', () => {
    const f = apiRouteFiles().find((x) => patternOf(x) === '/api/auth/logout');
    if (f) expect(exportedMethods(f)).toEqual(['POST']);
  });
});
