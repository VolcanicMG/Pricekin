// H4c/v0.13: while the TOTP policy covers an unenrolled user, every signed-in route answers
// `totp_enroll_required` except the enrollment allowlist; admin routes stay a 404 for members.
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { api, apiRouteFiles, concrete, patternOf, user, type Method } from '../helpers/api';

afterAll(() => pool.end());
const setPolicy = (p: string) =>
  query("insert into app_settings (key, value) values ('totp_policy', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(p)]);
afterEach(() => setPolicy('off'));

/** Every `export const M = route({...})` with its auth level and enrollment flag, read statically. */
function exportsWithOpts() {
  const out: { method: Method; path: string; auth: string; enroll: boolean }[] = [];
  for (const f of apiRouteFiles()) {
    for (const m of readFileSync(f, 'utf8').matchAll(/export const (\w+) = route\(\{([^}]*)\}/g)) {
      out.push({ method: m[1] as Method, path: concrete(patternOf(f)), auth: /auth: '(\w+)'/.exec(m[2]!)![1]!, enroll: /allowTotpPending: true/.test(m[2]!) });
    }
  }
  return out;
}

describe('H4c TOTP policy (v0.13)', () => {
  const all = exportsWithOpts();
  const gated = all.filter((e) => e.auth === 'user' || e.auth === 'admin');

  it('the enrollment allowlist is exactly GET /api/me, POST /api/auth/step-up and POST /api/auth/totp', () => {
    expect(all.filter((e) => e.enroll).map((e) => `${e.method} ${e.path}`).sort()).toEqual(['GET /api/me', 'POST /api/auth/step-up', 'POST /api/auth/totp']);
  });

  it("'everyone': an unenrolled member and admin (even stepped up) reach nothing else; admin routes 404 members", async () => {
    await setPolicy('everyone');
    const member = await user({ stepUp: true });
    const admin = await user({ role: 'admin', totp: false, stepUp: true });
    const bad: string[] = [];
    for (const e of gated.filter((x) => !x.enroll)) {
      for (const [who, as] of [['member', member], ['admin', admin]] as const) {
        const r = await api(e.method, e.path, { as });
        const want = who === 'member' && e.auth === 'admin' ? 404 : 'totp_enroll_required';
        const got = r.status === 404 ? 404 : r.json?.error?.code;
        if (got !== want) bad.push(`${who} ${e.method} ${e.path}: ${r.status} ${got}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("'off' and 'admins' leave enrolled users and (for 'admins') unenrolled members alone", async () => {
    const member = await user();
    const enrolled = await user({ role: 'admin', totp: true });
    for (const p of ['off', 'admins']) {
      await setPolicy(p);
      expect((await api('GET', '/api/me/sessions', { as: member })).status).toBe(200);
      expect((await api('GET', '/api/admin/settings', { as: enrolled })).status).toBe(200);
    }
  });
});
