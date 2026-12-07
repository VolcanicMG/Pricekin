// C4/C5: secrets are write-only. No response, audit row or job ever carries the value.
// v0.28: AI (and `ai_key`) is gone; the only secret is the server-generated VAPID private key.
import { afterAll, describe, expect, it } from 'vitest';
import { getSecret } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import { api, apiRouteFiles, concrete, exportedMethods, has, missing, patternOf, user } from '../helpers/api';

afterAll(async () => {
  // push state is instance-wide: leave it as other files expect (off, no keys)
  await query("delete from app_settings where key = 'push'");
  await query("delete from app_secrets where name = 'vapid_private_key'");
  await pool.end();
});

describe.skipIf(missing('POST /api/admin/push'))('C4 write-only secrets', () => {
  it('no route sets or reads secrets directly (v0.28: /api/admin/secrets and /api/admin/ai are gone)', () => {
    for (const p of ['GET /api/admin/secrets', 'PUT /api/admin/secrets/x', 'GET /api/admin/ai', 'PUT /api/admin/ai']) {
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
});
