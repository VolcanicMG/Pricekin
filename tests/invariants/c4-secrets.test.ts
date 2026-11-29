// C4/C5: secrets are write-only. No response, audit row or job ever carries the value.
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, type Json, api, apiRouteFiles, concrete, exportedMethods, missing, patternOf, user } from '../helpers/api';

afterAll(() => pool.end());
// Env fallback (N5) would report source:'env'; this suite tests the DB path only.
delete process.env.AI_API_KEY;
delete process.env.AI_PROVIDER;

const SENTINEL = `qa-secret-${Date.now()}-SENTINEL-value`;
const STATUS_KEYS = ['configured', 'name', 'source', 'updatedAt'];
const rows = (json: Json): Json[] => (Array.isArray(json) ? json : (json?.secrets ?? []));
/** ai_key is sealed with AAD `ai_key|<provider>` (C1/v0.4), so set the provider before the key. */
const setProvider = (as: Actor, provider: 'anthropic' | 'openai' | null) =>
  api('PUT', '/api/admin/ai', { as, body: { provider, model: provider ? 'qa-model' : null, dailyPerUser: 30, dailyGlobal: 500 } });
const aiKeyStatus = async (as: Actor) => rows((await api('GET', '/api/admin/secrets', { as })).json).find((x) => x.name === 'ai_key');

describe.skipIf(missing('GET /api/admin/secrets', 'PUT /api/admin/secrets/x'))('C4 write-only secrets', () => {
  it('PUT needs admin + step-up: members 404, no step-up 403', async () => {
    const member = await user();
    const noStep = await user({ role: 'admin' });
    expect((await api('PUT', '/api/admin/secrets/ai_key', { as: member, body: { value: SENTINEL } })).status).toBe(404);
    const r = await api('PUT', '/api/admin/secrets/ai_key', { as: noStep, body: { value: SENTINEL } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('step_up_required');
  });

  it('after a write, reads return status only and the value appears nowhere', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    expect((await setProvider(admin, 'anthropic')).status).toBeLessThan(300);
    const put = await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body: { value: SENTINEL } });
    expect(put.status).toBeLessThan(300);
    expect(put.text).not.toContain(SENTINEL);

    const list = await api('GET', '/api/admin/secrets', { as: admin });
    const ai = rows(list.json).find((s) => s.name === 'ai_key');
    expect(ai).toMatchObject({ configured: true, source: 'db' });
    for (const s of rows(list.json)) expect(Object.keys(s).sort()).toEqual(STATUS_KEYS);

    // Every GET the admin can reach.
    for (const f of apiRouteFiles())
      if (exportedMethods(f).includes('GET')) expect((await api('GET', concrete(patternOf(f)), { as: admin })).text).not.toContain(SENTINEL);

    const leaks = await query(
      `select 'audit' as t from audit_log where meta::text like $1 or coalesce(target,'') like $1
       union all select 'jobs' from jobs where payload::text like $1 or coalesce(last_error,'') like $1
       union all select 'settings' from app_settings where value::text like $1
       union all select 'secrets' from app_secrets where position(convert_to($2, 'UTF8') in envelope) > 0 or aad_context like $1`,
      [`%${SENTINEL}%`, SENTINEL],
    );
    expect(leaks).toEqual([]);
    const audited = await query(`select 1 from audit_log where action like 'secret.%' and actor_id = $1`, [admin.id]);
    expect(audited.length).toBeGreaterThan(0); // C5
  });

  it('validation errors never echo the submitted value', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    for (const body of [{ value: SENTINEL, extra: 1 }, { value: `${SENTINEL}${'x'.repeat(10_000)}` }, { valu: SENTINEL }]) {
      const r = await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body });
      expect(r.status).toBe(400);
      expect(r.text).not.toContain(SENTINEL);
    }
    expect((await api('PUT', '/api/admin/secrets/not_a_secret', { as: admin, body: { value: SENTINEL } })).text).not.toContain(SENTINEL);
  });

  it.skipIf(missing('GET /api/admin/ai'))('AI config read carries no key material', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    await setProvider(admin, 'anthropic');
    await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body: { value: SENTINEL } });
    const r = await api('GET', '/api/admin/ai', { as: admin });
    expect(r.text).not.toContain(SENTINEL);
    expect(r.text).not.toMatch(/"(key|apiKey|secret|value)"\s*:/);
  });

  it.skipIf(missing('PUT /api/admin/ai'))('the key is bound to its provider (C1 AAD): changing provider makes it unusable, switching back restores it', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    // Written with no provider: sealed under ai_key|none, so setting a provider orphans it.
    await setProvider(admin, null);
    await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body: { value: SENTINEL } });
    await setProvider(admin, 'anthropic');
    expect(await aiKeyStatus(admin)).toMatchObject({ configured: false, source: null });

    await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body: { value: SENTINEL } });
    expect(await aiKeyStatus(admin)).toMatchObject({ configured: true, source: 'db' });
    await setProvider(admin, 'openai');
    expect(await aiKeyStatus(admin)).toMatchObject({ configured: false });
    await setProvider(admin, 'anthropic');
    expect(await aiKeyStatus(admin)).toMatchObject({ configured: true, source: 'db' });
  });
});
