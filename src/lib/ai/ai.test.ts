import { readFile } from 'node:fs/promises';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as modelsGET } from '@/app/api/admin/ai/models/route';
import { GET as aiGET, PUT as aiPUT } from '@/app/api/admin/ai/route';
import { POST as testPOST } from '@/app/api/admin/ai/test/route';
import { createSession } from '@/lib/auth/session';
import { getSecret, secretStatus, setSecret } from '@/lib/crypto/secrets';
import { pool, query, tx } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { safeFetch, SafeFetchError } from '@/lib/net/safeFetch';
import { getAiConfig, putAiConfig } from './config';
import { classifyItemTypes, ITEM_TYPES_SYSTEM, setAiItemTypes } from './itemTypes';

vi.mock('@/lib/net/safeFetch', async (orig) => ({ ...(await orig<typeof import('@/lib/net/safeFetch')>()), safeFetch: vi.fn() }));
const fetchMock = vi.mocked(safeFetch);

const ORIGIN = process.env.APP_ORIGIN!;
const KEY = 'sk-test-SUPERSECRETKEY-123';
const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
const anthropicText = (text: string) => ok({ content: [{ type: 'text', text }] });
const openaiText = (text: string) => ok({ output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }] });

let n = 0;
async function mkUser(role: 'admin' | 'member' = 'member') {
  const [u] = await query<{ id: string }>(
    "insert into users (email, display_name, password_hash, role, status, totp_enabled) values ($1, 'A', 'x', $2, 'active', true) returning id",
    [`ai${++n}.${Date.now()}@example.test`, role],
  );
  return u!.id;
}
let actor = '';
async function configure(o: { provider?: 'anthropic' | 'openai' | null; perUser?: number; global?: number; key?: boolean } = {}) {
  actor ||= await mkUser('admin');
  await putAiConfig(actor, '192.0.2.1/32', { provider: o.provider === undefined ? 'anthropic' : o.provider, model: 'model-x', dailyPerUser: o.perUser ?? 30, dailyGlobal: o.global ?? 500 });
  if (o.key !== false && o.provider !== null) await setSecret('ai_key', KEY, actor);
}

beforeEach(async () => {
  fetchMock.mockReset();
  __resetRateLimitsForTests();
  delete process.env.AI_API_KEY;
  await query('delete from ai_usage');
  await query("delete from app_secrets where name = 'ai_key'");
  await query("insert into app_settings (key, value) values ('ai_item_types', 'true') on conflict (key) do update set value = excluded.value");
});
afterAll(() => pool.end());
vi.spyOn(console, 'log').mockImplementation(() => {});

// Provider plumbing, caps and key handling are exercised through classifyItemTypes (`complete`), the only AI caller.
const TYPES_REPLY = JSON.stringify({ types: ['toys'] });
/** One classify call; ['toys'] when the provider answered, ['other'] when AI was off, capped or failed. */
const ask = (userId: string) => classifyItemTypes(['Lego castle'], userId);
describe('provider plumbing, caps and key handling', () => {
  it('complete() sends only the fixed prompt + input through safeFetch S1b, 256 KB, max_tokens ≤512', async () => {
    await configure();
    await setAiItemTypes(actor, '192.0.2.1/32', true);
    const user = await mkUser();
    fetchMock.mockResolvedValueOnce(anthropicText(JSON.stringify({ types: ['toys'] })));
    expect(await classifyItemTypes(['Lego castle'], user)).toEqual(['toys']);
    const [url, opts] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(opts).toMatchObject({ method: 'POST', redirect: 'error', timeoutMs: 10_000, maxBytes: 256 * 1024 });
    expect(opts!.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
    expect(JSON.parse(opts!.body as string)).toEqual({
      model: 'model-x', max_tokens: 512, system: ITEM_TYPES_SYSTEM, messages: [{ role: 'user', content: '["Lego castle"]' }],
    });
    await setAiItemTypes(actor, '192.0.2.1/32', false);
  });

  it('openai uses the Responses API with a Bearer key', async () => {
    await configure({ provider: 'openai' });
    await setAiItemTypes(actor, '192.0.2.1/32', true);
    fetchMock.mockResolvedValueOnce(openaiText(JSON.stringify({ types: ['books'] })));
    expect(await classifyItemTypes(['A novel'], await mkUser())).toEqual(['books']);
    const [url, opts] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(opts!.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    expect(JSON.parse(opts!.body as string)).toMatchObject({ instructions: ITEM_TYPES_SYSTEM, input: '["A novel"]', max_output_tokens: 512, store: false });
    await setAiItemTypes(actor, '192.0.2.1/32', false);
  });

  it('no call when AI is off or the key is missing', async () => {
    const user = await mkUser();
    await configure({ provider: null });
    expect(await ask(user)).toEqual(['other']);
    await configure({ key: false });
    expect(await ask(user)).toEqual(['other']);
    await configure();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('errors → other, and logs carry neither the key nor the provider body', async () => {
    await configure();
    const user = await mkUser();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new SafeFetchError('timeout', 'timed out after 10000 ms: https://api.anthropic.com/v1/messages'));
    expect(await ask(user)).toEqual(['other']);
    fetchMock.mockResolvedValueOnce(new Response(`{"error":"bad key ${KEY} body-secret-detail"}`, { status: 401 }));
    expect(await ask(user)).toEqual(['other']);
    fetchMock.mockResolvedValueOnce(anthropicText('I cannot do that, here is prose instead'));
    expect(await ask(user)).toEqual(['other']);
    const logs = JSON.stringify(warn.mock.calls);
    expect(logs).toContain('timeout');
    expect(logs).toContain('401');
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain('body-secret-detail');
    warn.mockRestore();
  });

  it('v0.17: no limits by default (0 = unlimited); usage is still recorded', async () => {
    await query("delete from app_settings where key = 'ai'");
    expect(await getAiConfig()).toMatchObject({ dailyPerUser: 0, dailyGlobal: 0 });
    await configure({ perUser: 0, global: 0 });
    const user = await mkUser();
    fetchMock.mockImplementation(async () => anthropicText(TYPES_REPLY));
    for (let i = 0; i < 40; i++) expect(await ask(user)).toEqual(['toys']);
    expect(fetchMock).toHaveBeenCalledTimes(40);
    const [u] = await query<{ calls: number }>('select calls from ai_usage where user_id = $1', [user]);
    expect(u!.calls).toBe(40);
  });

  it('migration 011: the old 30/500 defaults become unlimited, other admin-set limits stay', async () => {
    const sql = await readFile(new URL('../../../db/migrations/011_ai_limits_optional.sql', import.meta.url), 'utf8');
    const run = async (v: object) => {
      await query("insert into app_settings (key, value) values ('ai', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(v)]);
      await tx(async (c) => void (await c.query(sql)));
      return (await query<{ value: Record<string, unknown> }>("select value from app_settings where key = 'ai'"))[0]!.value;
    };
    expect(await run({ provider: 'anthropic', model: 'm', dailyPerUser: 30, dailyGlobal: 500 })).toMatchObject({ dailyPerUser: 0, dailyGlobal: 0, model: 'm' });
    expect(await run({ provider: 'anthropic', model: 'm', dailyPerUser: 12, dailyGlobal: 900 })).toMatchObject({ dailyPerUser: 12, dailyGlobal: 900 });
  });

  it('an admin-set per-user cap: counted before the call, rejections count, row stops at cap+1', async () => {
    await configure({ perUser: 3 });
    const user = await mkUser();
    fetchMock.mockImplementation(async () => anthropicText(TYPES_REPLY));
    for (let i = 0; i < 5; i++) await ask(user);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [u] = await query<{ calls: number }>('select calls from ai_usage where user_id = $1', [user]);
    expect(u!.calls).toBe(4);
  });

  it('race: 12 concurrent calls with a per-user cap of 3 make exactly 3 provider calls', async () => {
    await configure({ perUser: 3 });
    const user = await mkUser();
    fetchMock.mockImplementation(async () => anthropicText(TYPES_REPLY));
    const r = await Promise.all(Array.from({ length: 12 }, () => ask(user)));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(r.filter((x) => x[0] === 'toys')).toHaveLength(3);
  });

  it('global cap across users and callers', async () => {
    await configure({ perUser: 10, global: 3 });
    await setAiItemTypes(actor, '192.0.2.1/32', true);
    fetchMock.mockImplementation(async () => anthropicText(TYPES_REPLY));
    const [a, b] = [await mkUser(), await mkUser()];
    await ask(a);
    await classifyItemTypes(['x'], a);
    await ask(b);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await ask(b)).toEqual(['other']);
    expect(await classifyItemTypes(['x'], b)).toEqual(['other']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await setAiItemTypes(actor, '192.0.2.1/32', false);
  });

  it('AAD binding: switching provider leaves the stored key unopenable → AI is off until re-entered', async () => {
    await configure();
    const user = await mkUser();
    await putAiConfig(actor, '192.0.2.1/32', { provider: 'openai', model: 'model-x', dailyPerUser: 30, dailyGlobal: 500 });
    expect(await getSecret('ai_key')).toBeNull();
    expect((await secretStatus()).find((s) => s.name === 'ai_key')).toMatchObject({ configured: false });
    expect(await ask(user)).toEqual(['other']);
    expect(fetchMock).not.toHaveBeenCalled();
    const [a] = await query<{ meta: { providerChanged: boolean } }>("select meta from audit_log where action = 'ai.config' order by id desc limit 1");
    expect(a!.meta.providerChanged).toBe(true);
  });
});

describe('admin AI routes', () => {
  async function adminCookie() {
    const s = await createSession(await mkUser('admin'));
    await query('update sessions set step_up_at = now() where token_hash = $1', [s.tokenHash]);
    return `__Host-pk_session=${s.token}`;
  }
  const req = (cookie: string, method = 'GET', body?: unknown) =>
    new Request(`${ORIGIN}/api/admin/ai`, {
      method,
      headers: { cookie, 'x-real-ip': '192.0.2.20', ...(method !== 'GET' ? { origin: ORIGIN, 'x-pricekin': '1' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('GET/PUT config (validated), models fetched server-side and capped, test returns ok/error only', async () => {
    const c = await adminCookie();
    expect(await (await aiGET(req(c))).json()).toMatchObject({ provider: expect.anything() });
    expect((await aiPUT(req(c, 'PUT', { provider: 'gemini', model: null, dailyPerUser: 1, dailyGlobal: 1 }))).status).toBe(400);
    expect((await aiPUT(req(c, 'PUT', { provider: 'anthropic', model: 'bad model!', dailyPerUser: 1, dailyGlobal: 1 }))).status).toBe(400);
    const put = await aiPUT(req(c, 'PUT', { provider: 'anthropic', model: 'claude-x', dailyPerUser: 5, dailyGlobal: 50 }));
    expect(await put.json()).toEqual({ provider: 'anthropic', model: 'claude-x', dailyPerUser: 5, dailyGlobal: 50 });

    expect((await modelsGET(req(c))).status).toBe(503); // no key yet
    await setSecret('ai_key', KEY, null);
    const ids = [...Array.from({ length: 250 }, (_, i) => ({ id: `m-${String(i).padStart(3, '0')}` })), { id: '<script>' }, { id: 5 }, { id: 'm-000' }];
    fetchMock.mockResolvedValueOnce(ok({ data: ids, has_more: false }));
    const models = ((await (await modelsGET(req(c))).json()) as { models: string[] }).models;
    expect(models).toHaveLength(200);
    expect(models).not.toContain('<script>');
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.anthropic.com/v1/models?limit=1000');

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(anthropicText('OK'));
    expect(await (await testPOST(req(c, 'POST'))).json()).toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(new Response(`{"error":{"message":"invalid x-api-key ${KEY}"}}`, { status: 401 }));
    const bad = await testPOST(req(c, 'POST'));
    expect(await bad.text()).toBe('{"ok":false}');
  });

  it('PUT needs step-up; members get 404', async () => {
    const s = await createSession(await mkUser('admin'));
    const noStep = await aiPUT(req(`__Host-pk_session=${s.token}`, 'PUT', { provider: null, model: null, dailyPerUser: 1, dailyGlobal: 1 }));
    expect(((await noStep.json()) as { error: { code: string } }).error.code).toBe('step_up_required');
    const m = await createSession(await mkUser());
    expect((await aiGET(req(`__Host-pk_session=${m.token}`))).status).toBe(404);
  });
});
