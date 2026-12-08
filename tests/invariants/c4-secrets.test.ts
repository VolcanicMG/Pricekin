// C4/C5: secrets are write-only. No response, audit row or job ever carries the value.
// v0.28: AI (and `ai_key`) was removed; v0.31 brings `ai_key` back, write-only (PUT/DELETE /api/admin/ai/key).
import { afterAll, describe, expect, it } from 'vitest';
import { getSecret } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import { api, apiRouteFiles, concrete, exportedMethods, has, missing, patternOf, user } from '../helpers/api';

afterAll(async () => {
  // push state is instance-wide: leave it as other files expect (off, no keys)
  await query("delete from app_settings where key = 'push'");
  await query("delete from app_secrets where name in ('vapid_private_key', 'ai_key')");
  await query("delete from app_settings where key = 'ai_store_search'");
  await pool.end();
});

describe.skipIf(missing('POST /api/admin/push'))('C4 write-only secrets', () => {
  it('no generic secrets route (v0.28); the only key route is write-only (v0.31)', () => {
    expect(has('GET', '/api/admin/ai/key')).toBe(false);
    for (const p of ['GET /api/admin/secrets', 'PUT /api/admin/secrets/x']) {
      const [m, path] = p.split(' ') as ['GET' | 'PUT', string];
      expect(has(m, path), p).toBe(false);
    }
  });

  it('after the VAPID key is generated, its private half appears in no response, audit row, job or setting', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    // start with no pair, so this admin generates (and seals) a fresh one
    await query("delete from app_settings where key = 'push'");
    await query("delete from app_secrets where name = 'vapid_private_key'");
    expect((await api('POST', '/api/admin/push', { as: admin })).status).toBeLessThan(300);
    const secret = await getSecret('vapid_private_key');
    expect(secret).toBeTruthy();

    // Every GET the admin can reach.
    for (const f of apiRouteFiles())
      if (exportedMethods(f).includes('GET')) expect((await api('GET', concrete(patternOf(f)), { as: admin })).text).not.toContain(secret!);

    const leaks = await query(
      `select 'audit' as t from audit_log where meta::text like $1 or coalesce(target,'') like $1
       union all select 'jobs' from jobs where payload::text like $1 or coalesce(last_error,'') like $1
       union all select 'settings' from app_settings where value::text like $1
       union all select 'secrets' from app_secrets where position(convert_to($2, 'UTF8') in envelope) > 0 or aad_context like $1`,
      [`%${secret}%`, secret],
    );
    expect(leaks).toEqual([]);
    const audited = await query(`select 1 from audit_log where action like 'secret.%' and actor_id = $1`, [admin.id]);
    expect(audited.length).toBeGreaterThan(0); // C5
  });

  it.skipIf(missing('PUT /api/admin/ai/key', 'GET /api/admin/ai'))('v0.31 ai_key: step-up to set, never readable back, audited without the value', async () => {
    const value = `sk-ant-${'z'.repeat(40)}`;
    const member = await user({ stepUp: true });
    expect((await api('PUT', '/api/admin/ai/key', { as: member, body: { value } })).status).toBe(404);
    const noStepUp = await user({ role: 'admin' });
    expect((await api('PUT', '/api/admin/ai/key', { as: noStepUp, body: { value } })).json.error.code).toBe('step_up_required');
    expect((await api('PUT', '/api/admin/ai', { as: noStepUp, body: { enabled: true, model: 'claude-opus-5-5', country: 'US', perUserDay: 10, perInstanceDay: 50 } })).json.error.code).toBe('step_up_required');
    const admin = await user({ role: 'admin', stepUp: true });
    expect((await api('POST', '/api/admin/ai/test', { as: admin })).json).toEqual({ ok: false, error: 'not_configured' });
    expect((await api('PUT', '/api/admin/ai/key', { as: admin, body: { value } })).status).toBe(204);
    expect(await getSecret('ai_key')).toBe(value);
    const put = await api('PUT', '/api/admin/ai', { as: admin, body: { enabled: true, model: 'claude-haiku-5-5', country: 'gb', perUserDay: 3, perInstanceDay: 20 } });
    expect(put.json).toMatchObject({ enabled: true, model: 'claude-haiku-5-5', country: 'GB', perUserDay: 3, perInstanceDay: 20, keySet: true });
    for (const f of apiRouteFiles())
      if (exportedMethods(f).includes('GET')) expect((await api('GET', concrete(patternOf(f)), { as: admin })).text).not.toContain(value);
    const leaks = await query("select 1 from audit_log where meta::text like $1 or coalesce(target, '') like $1", [`%${value}%`]);
    expect(leaks).toEqual([]);
    expect(await query("select 1 from audit_log where action = 'secret.set' and target = 'ai_key' and actor_id = $1", [admin.id])).toHaveLength(1);
    expect(await query("select 1 from audit_log where action = 'settings.ai_store_search' and actor_id = $1", [admin.id])).toHaveLength(1);
    expect((await api('DELETE', '/api/admin/ai/key', { as: admin })).status).toBe(204);
    expect((await api('GET', '/api/admin/ai', { as: admin })).json.keySet).toBe(false);
  });
});
