import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import type { SecretName } from '@/lib/types';
import {
  __resetKeyringForTests, assertAppKey, deleteSecret, getSecret, hmac, hmacAll, open, rekey, seal, secretStatus, setSecret,
} from './secrets';

const key = () => randomBytes(32).toString('base64');
const K1 = key();
const K2 = key();

function useKeys(primary: string | undefined, old?: string, file?: string) {
  for (const [k, v] of Object.entries({ APP_KEY: primary, APP_KEY_OLD: old, APP_KEY_FILE: file })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  __resetKeyringForTests();
}

beforeEach(async () => {
  useKeys(K1);
  await query('delete from app_secrets');
  await query("delete from app_settings where key = 'ai'");
  delete process.env.AI_API_KEY;
  delete process.env.AI_PROVIDER;
});
afterAll(() => pool.end());

/** Configures `provider` in app_settings.ai and binds the env key to `envProvider` (N5). */
async function bindEnv(provider: string | null, envProvider?: string) {
  await query("insert into app_settings (key, value) values ('ai', $1) on conflict (key) do update set value = excluded.value", [
    { provider, model: 'm', dailyPerUser: 30, dailyGlobal: 500 },
  ]);
  if (envProvider === undefined) delete process.env.AI_PROVIDER;
  else process.env.AI_PROVIDER = envProvider;
}

describe('envelope (C1)', () => {
  it('round-trips with a fresh IV and the v1 layout', () => {
    const a = seal('hunter2', 'ctx');
    const b = seal('hunter2', 'ctx');
    expect(a[0]).toBe(0x01);
    expect(a.length).toBe(2 + 12 + 16 + 7);
    expect(a.subarray(2, 14).equals(b.subarray(2, 14))).toBe(false);
    expect(open(a, 'ctx')).toBe('hunter2');
  });

  it('fails on wrong AAD, tampering, truncation and a bad version byte', () => {
    const env = seal('v', 'ctx');
    expect(() => open(env, 'other')).toThrow('envelope failed authentication');
    for (const i of [1, 5, 20, env.length - 1]) {
      const t = Buffer.from(env);
      t[i]! ^= 1;
      expect(() => open(t, 'ctx')).toThrow();
    }
    expect(() => open(env.subarray(0, 20), 'ctx')).toThrow();
    const v = Buffer.from(env);
    v[0] = 0x02;
    expect(() => open(v, 'ctx')).toThrow();
  });

  it('error messages never contain the plaintext or key', () => {
    const env = seal('topsecretvalue', 'ctx');
    try {
      open(env, 'x');
    } catch (e) {
      expect(String(e)).not.toMatch(/topsecretvalue/);
      expect(String(e)).not.toContain(K1);
    }
  });

  it('hmac is keyed by APP_KEY and hmacAll covers the ring', () => {
    const m1 = hmac('x');
    expect(m1).toHaveLength(32);
    useKeys(K2, K1);
    expect(hmac('x').equals(m1)).toBe(false);
    expect(hmacAll('x')[1]!.equals(m1)).toBe(true);
  });
});

describe('key loading (C2)', () => {
  it('missing, short, non-base64 key and any malformed APP_KEY_OLD entry throw', () => {
    useKeys(undefined);
    expect(() => assertAppKey()).toThrow(/required/);
    useKeys(randomBytes(16).toString('base64'));
    expect(() => assertAppKey()).toThrow(/32 bytes/);
    useKeys('not base64 !!!');
    expect(() => assertAppKey()).toThrow(/32 bytes/);
    useKeys(K1, `${K2},garbage`);
    expect(() => assertAppKey()).toThrow(/APP_KEY_OLD entry 2/);
    useKeys(K1, `${K2},`);
    expect(() => assertAppKey()).toThrow(/APP_KEY_OLD entry 2/);
    useKeys(K1, K2);
    expect(() => assertAppKey()).not.toThrow();
  });

  it('a malformed key error never echoes the value', () => {
    const bad = randomBytes(20).toString('base64');
    useKeys(bad);
    expect(() => assertAppKey()).toThrow(expect.objectContaining({ message: expect.not.stringContaining(bad) }));
  });

  it('APP_KEY_FILE is preferred over APP_KEY', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pk-key-'));
    const file = path.join(dir, 'app_key');
    writeFileSync(file, `${K2}\n`);
    useKeys(K2);
    const env = seal('v', 'ctx');
    useKeys(K1, undefined, file);
    expect(open(env, 'ctx')).toBe('v'); // the file's key (K2) is primary, APP_KEY (K1) is ignored
    useKeys(K1);
    expect(() => open(env, 'ctx')).toThrow();
    useKeys(K1, undefined, path.join(dir, 'missing'));
    expect(() => assertAppKey()).toThrow(/unreadable/);
  });
});

describe('rotation (C3)', () => {
  it('old key decrypts, new writes use the primary, rekey moves everything', async () => {
    const oldEnv = seal('totp-secret', 'other');
    await setSecret('vapid_private_key', 'bb-old', null);
    const [u] = await query<{ id: string }>(
      "insert into users (email, display_name, password_hash, status) values ('rekey@test', 'R', 'x', 'active') returning id",
    );
    await query('update users set totp_secret_enc = $1 where id = $2', [seal('JBSWY3DP', `totp|${u!.id}`), u!.id]);
    // An orphan sealed under a key nobody has any more.
    useKeys(key());
    await query("insert into app_secrets (name, envelope, aad_context) values ('ai_key', $1, 'ai_key|none')", [
      seal('lost', 'ai_key|none'),
    ]);

    useKeys(K2, K1);
    expect(open(oldEnv, 'other')).toBe('totp-secret');
    expect(await getSecret('vapid_private_key')).toBe('bb-old');
    expect(seal('x', 'c')[1]).toBe(seal('y', 'c')[1]); // primary keyId
    useKeys(K2);
    expect(() => open(oldEnv, 'other')).toThrow(); // K2 alone can't read K1 envelopes

    useKeys(K2, K1);
    const r = await rekey();
    // Other files' TOTP rows (sealed under this run's global key) are leftovers here too; check ours.
    expect(r.resealed).toBeGreaterThanOrEqual(2);
    expect(r.leftovers).toContain('app_secrets:ai_key');
    expect(r.leftovers).not.toContain(`users:${u!.id}`);
    expect(r.leftovers).not.toContain('app_secrets:vapid_private_key');

    useKeys(K2); // retire K1
    expect(await getSecret('vapid_private_key')).toBe('bb-old');
    const [row] = await query<{ totp_secret_enc: Buffer }>('select totp_secret_enc from users where id = $1', [u!.id]);
    expect(open(row!.totp_secret_enc, `totp|${u!.id}`)).toBe('JBSWY3DP');
  });
});

describe('write-only secrets (C4-C6)', () => {
  it('set/get/delete with env fallback, audited without the value', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await bindEnv('anthropic', 'anthropic');
    process.env.AI_API_KEY = 'from-env';
    expect(await getSecret('ai_key')).toBe('from-env');
    await setSecret('ai_key', 'from-db-value', null);
    expect(await getSecret('ai_key')).toBe('from-db-value');
    await deleteSecret('ai_key', null);
    expect(await getSecret('ai_key')).toBe('from-env');
    delete process.env.AI_API_KEY;
    expect(await getSecret('ai_key')).toBeNull();
    expect(await getSecret('vapid_private_key')).toBeNull();

    const rows = await query<{ action: string; target: string; meta: unknown }>(
      "select action, target, meta from audit_log where action like 'secret.%' order by id desc limit 2",
    );
    expect(rows.map((r) => r.action)).toEqual(['secret.delete', 'secret.set']);
    expect(JSON.stringify(rows)).not.toContain('from-db-value');
    expect(JSON.stringify(log.mock.calls)).not.toContain('from-db-value');
    const [stored] = await query<{ n: number }>("select count(*)::int as n from app_secrets where envelope::text like '%from-db%'");
    expect(stored!.n).toBe(0);
    log.mockRestore();
  });

  it('rejects empty, oversized and unknown secrets', async () => {
    await expect(setSecret('ai_key', '', null)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(setSecret('ai_key', 'x'.repeat(8193), null)).rejects.toMatchObject({ code: 'bad_request' });
    // Untrusted names can still arrive from a route; the dropped v0.8 names must be refused.
    for (const dropped of ['bestbuy_api_key', 'ebay_client_id', 'ebay_client_secret']) {
      await expect(setSecret(dropped as unknown as SecretName, 'x', null)).rejects.toMatchObject({ code: 'bad_request' });
    }
    await expect(setSecret('nope' as never, 'x', null)).rejects.toThrow();
  });

  it('secretStatus reports configured/source/updatedAt and never a value', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await bindEnv('openai', 'openai');
    process.env.AI_API_KEY = 'env-ai-value';
    process.env.EBAY_CLIENT_ID = 'ignored-now';
    await setSecret('vapid_private_key', 'db-vapid-value', null);
    const status = await secretStatus();
    expect(status.map((s) => s.name).sort()).toEqual(['ai_key', 'brave_key', 'vapid_private_key']);
    for (const s of status) expect(Object.keys(s).sort()).toEqual(['configured', 'name', 'source', 'updatedAt']);
    expect(status.find((s) => s.name === 'vapid_private_key')).toMatchObject({ configured: true, source: 'db' });
    expect(status.find((s) => s.name === 'ai_key')).toEqual({ name: 'ai_key', configured: true, source: 'env', updatedAt: null });
    expect(await getSecret('ebay_client_id' as unknown as SecretName)).toBeNull(); // no env fallback any more
    delete process.env.EBAY_CLIENT_ID;
    expect(JSON.stringify(status)).not.toMatch(/value/);
  });

  it('N5: AI_API_KEY counts only when AI_PROVIDER names the configured provider', async () => {
    process.env.AI_API_KEY = 'env-ai-value';
    await bindEnv('anthropic', 'anthropic');
    expect(await getSecret('ai_key')).toBe('env-ai-value');
    await bindEnv('openai', 'anthropic'); // a hijacked admin flips the provider
    expect(await getSecret('ai_key')).toBeNull();
    expect((await secretStatus()).find((s) => s.name === 'ai_key')).toEqual({ name: 'ai_key', configured: false, source: null, updatedAt: null });
    await bindEnv('anthropic'); // AI_PROVIDER unset
    expect(await getSecret('ai_key')).toBeNull();
    await bindEnv(null, 'none'); // AI off can't be "matched"
    expect(await getSecret('ai_key')).toBeNull();
    await bindEnv('openai', ' openai ');
    expect(await getSecret('ai_key')).toBe('env-ai-value');
  });

  it('ai_key is bound to the provider: a provider change means not configured', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const setAi = (provider: string | null) =>
      query("insert into app_settings (key, value) values ('ai', $1) on conflict (key) do update set value = excluded.value", [
        { provider, model: 'm', dailyPerUser: 30, dailyGlobal: 500 },
      ]);
    await setAi('anthropic');
    await setSecret('ai_key', 'sk-ant-value', null);
    const [row] = await query<{ aad_context: string }>("select aad_context from app_secrets where name = 'ai_key'");
    expect(row!.aad_context).toBe('ai_key|anthropic');
    expect(await getSecret('ai_key')).toBe('sk-ant-value');
    await setAi('openai');
    expect(await getSecret('ai_key')).toBeNull();
    expect((await secretStatus()).find((s) => s.name === 'ai_key')).toMatchObject({ configured: false, source: null });
    await setAi('anthropic');
    expect(await getSecret('ai_key')).toBe('sk-ant-value');
  });
});
