import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as modelsGET } from '@/app/api/admin/ai/models/route';
import { GET as aiGET, PUT as aiPUT } from '@/app/api/admin/ai/route';
import { POST as testPOST } from '@/app/api/admin/ai/test/route';
import { createSession } from '@/lib/auth/session';
import { getSecret, secretStatus, setSecret } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { safeFetch, SafeFetchError } from '@/lib/net/safeFetch';
import { putAiConfig } from './config';
import { discoverProducts, extractUrls } from './discover';
import { parseRewrite, REWRITE_SYSTEM, rewriteQuery } from './rewrite';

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
});
afterAll(() => pool.end());
vi.spyOn(console, 'log').mockImplementation(() => {});

describe('parseRewrite (strict ParsedQuery)', () => {
  const good = { terms: ['oled', 'tv'], specs: { size: '65 in' }, category: 'tv', minCents: 0, maxCents: 100000 };
  it('accepts a valid object (also fenced)', () => {
    expect(parseRewrite(JSON.stringify(good))).toEqual(good);
    expect(parseRewrite('```json\n' + JSON.stringify({ terms: [], specs: {} }) + '\n```')).toEqual({ terms: [], specs: {} });
  });
  it.each([
    ['not JSON', 'sure! here you go'],
    ['array', '[]'],
    ['null', 'null'],
    ['extra field', { ...good, rank: 1 }],
    ['missing terms', { specs: {} }],
    ['missing specs', { terms: [] }],
    ['11 terms', { terms: Array(11).fill('a'), specs: {} }],
    ['41-char term', { terms: ['x'.repeat(41)], specs: {} }],
    ['empty term', { terms: [''], specs: {} }],
    ['non-string term', { terms: [1], specs: {} }],
    ['9 specs', { terms: [], specs: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v'])) }],
    ['41-char spec value', { terms: [], specs: { k: 'x'.repeat(41) } }],
    ['bad spec key', { terms: [], specs: { '__proto__x<': 'v' } }],
    ['spec array', { terms: [], specs: ['a'] }],
    ['non-string spec value', { terms: [], specs: { k: 5 } }],
    ['unknown category', { terms: [], specs: {}, category: 'weapons' }],
    ['negative cents', { terms: [], specs: {}, minCents: -1 }],
    ['cents over 1e9', { terms: [], specs: {}, maxCents: 1e9 + 1 }],
    ['fractional cents', { terms: [], specs: {}, maxCents: 1.5 }],
    ['string cents', { terms: [], specs: {}, maxCents: '100' }],
    ['min > max', { terms: [], specs: {}, minCents: 5, maxCents: 4 }],
  ])('rejects %s', (_name, v) => {
    expect(parseRewrite(typeof v === 'string' ? v : JSON.stringify(v))).toBeNull();
  });
});

describe('rewriteQuery', () => {
  it('sends only q + the fixed system prompt through safeFetch S1b, max_tokens ≤256', async () => {
    await configure();
    const user = await mkUser();
    fetchMock.mockResolvedValueOnce(anthropicText(JSON.stringify({ terms: ['tv'], specs: {}, maxCents: 50000 })));
    expect(await rewriteQuery('cheap tv under $500', user)).toEqual({ terms: ['tv'], specs: {}, maxCents: 50000 });
    const [url, opts] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(opts).toMatchObject({ method: 'POST', redirect: 'error', timeoutMs: 10_000, maxBytes: 256 * 1024 });
    expect(opts!.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
    expect(JSON.parse(opts!.body as string)).toEqual({
      model: 'model-x', max_tokens: 256, system: REWRITE_SYSTEM, messages: [{ role: 'user', content: 'cheap tv under $500' }],
    });
  });

  it('openai uses the Responses API with a Bearer key', async () => {
    await configure({ provider: 'openai' });
    fetchMock.mockResolvedValueOnce(openaiText(JSON.stringify({ terms: ['x'], specs: {} })));
    expect(await rewriteQuery('x', await mkUser())).toEqual({ terms: ['x'], specs: {} });
    const [url, opts] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(opts!.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    expect(JSON.parse(opts!.body as string)).toMatchObject({ instructions: REWRITE_SYSTEM, input: 'x', max_output_tokens: 256, store: false });
  });

  it('null (no call) when AI is off, the key is missing, q is too long or empty', async () => {
    const user = await mkUser();
    await configure({ provider: null });
    expect(await rewriteQuery('tv', user)).toBeNull();
    await configure({ key: false });
    expect(await rewriteQuery('tv', user)).toBeNull();
    await configure();
    expect(await rewriteQuery('x'.repeat(201), user)).toBeNull();
    expect(await rewriteQuery('   ', user)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('errors → null, and logs carry neither the key nor the provider body', async () => {
    await configure();
    const user = await mkUser();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new SafeFetchError('timeout', 'timed out after 10000 ms: https://api.anthropic.com/v1/messages'));
    expect(await rewriteQuery('tv', user)).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response(`{"error":"bad key ${KEY} body-secret-detail"}`, { status: 401 }));
    expect(await rewriteQuery('tv', user)).toBeNull();
    fetchMock.mockResolvedValueOnce(anthropicText('I cannot do that, here is prose instead'));
    expect(await rewriteQuery('tv', user)).toBeNull();
    const logs = JSON.stringify(warn.mock.calls);
    expect(logs).toContain('timeout');
    expect(logs).toContain('401');
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain('body-secret-detail');
    warn.mockRestore();
  });

  it('per-user cap: counted before the call, rejections count, row stops at cap+1', async () => {
    await configure({ perUser: 3 });
    const user = await mkUser();
    fetchMock.mockImplementation(async () => anthropicText('{"terms":[],"specs":{}}'));
    for (let i = 0; i < 5; i++) await rewriteQuery('tv', user);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [u] = await query<{ calls: number }>('select calls from ai_usage where user_id = $1', [user]);
    expect(u!.calls).toBe(4);
  });

  it('race: 12 concurrent calls with a per-user cap of 3 make exactly 3 provider calls', async () => {
    await configure({ perUser: 3 });
    const user = await mkUser();
    fetchMock.mockImplementation(async () => anthropicText('{"terms":[],"specs":{}}'));
    const r = await Promise.all(Array.from({ length: 12 }, () => rewriteQuery('tv', user)));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(r.filter(Boolean)).toHaveLength(3);
  });

  it('global cap across users (discovery counts too)', async () => {
    await configure({ perUser: 10, global: 3 });
    fetchMock.mockImplementation(async () => anthropicText('{"terms":[],"specs":{}}'));
    const [a, b] = [await mkUser(), await mkUser()];
    await rewriteQuery('tv', a);
    await discoverProducts('tv', a);
    await rewriteQuery('tv', b);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await rewriteQuery('tv', b)).toBeNull();
    expect(await discoverProducts('tv', b)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('AAD binding: switching provider leaves the stored key unopenable → AI is off until re-entered', async () => {
    await configure();
    const user = await mkUser();
    await putAiConfig(actor, '192.0.2.1/32', { provider: 'openai', model: 'model-x', dailyPerUser: 30, dailyGlobal: 500 });
    expect(await getSecret('ai_key')).toBeNull();
    expect((await secretStatus()).find((s) => s.name === 'ai_key')).toMatchObject({ configured: false });
    expect(await rewriteQuery('tv', user)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const [a] = await query<{ meta: { providerChanged: boolean } }>("select meta from audit_log where action = 'ai.config' order by id desc limit 1");
    expect(a!.meta.providerChanged).toBe(true);
  });
});

describe('discoverProducts (v0.8)', () => {
  it('V8-3: only ≤10 safe, deduped http(s) URLs survive; prose, unsafe and credentialed URLs are dropped', async () => {
    await configure();
    const valid = Array.from({ length: 15 }, (_, i) => `https://shop${i}.example.com/p/${i}`);
    const text = [
      'Here are some great deals! Price $199.',
      'http://127.0.0.1/',
      'https://x:8443/',
      'https://intranet/',
      'javascript:alert(1)',
      'https://user:pw@shop.example.com/p',
      'http://169.254.169.254/latest/meta-data',
      `https://a.example.com/${'x'.repeat(2100)}`,
      ...valid.slice(0, 8).map((u) => `${u}.`),
      valid[0],
      ...valid.slice(8),
    ].join('\n');
    fetchMock.mockResolvedValueOnce(
      ok({
        content: [
          { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'javascript:alert(2)' }, { type: 'web_search_result', url: valid[1] }] },
          { type: 'text', text, citations: [{ url: 'https://[::1]/' }, { url: 'ftp://files.example.com/x' }] },
        ],
      }),
    );
    const r = await discoverProducts('oled tv 65', await mkUser());
    expect(r!.urls).toEqual(valid.slice(0, 10));
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]);
    expect(body.messages).toEqual([{ role: 'user', content: 'oled tv 65' }]);
    // F4: web search alone gets 1 MB; rewriteQuery keeps 256 KB (asserted above).
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'error', timeoutMs: 10_000, maxBytes: 1024 * 1024 });
  });

  it('openai web_search: URLs from citations and search sources; nothing valid → null', async () => {
    await configure({ provider: 'openai' });
    fetchMock.mockResolvedValueOnce(
      ok({
        output: [
          { type: 'web_search_call', action: { type: 'search', sources: [{ type: 'url', url: 'https://store.example.com/item/1' }] } },
          { type: 'message', content: [{ type: 'output_text', text: 'see links', annotations: [{ type: 'url_citation', url: 'https://store.example.com/item/2' }] }] },
        ],
      }),
    );
    const user = await mkUser();
    expect(await discoverProducts('desk', user)).toEqual({ urls: ['https://store.example.com/item/1', 'https://store.example.com/item/2'] });
    const sent = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(sent.tools).toEqual([{ type: 'web_search' }]);
    // audit: capped like Anthropic's max_uses
    expect(sent.max_tool_calls).toBe(3);
    fetchMock.mockResolvedValueOnce(openaiText('no links, sorry'));
    expect(await discoverProducts('desk', user)).toBeNull();
    expect(extractUrls('http://10.0.0.1/a https://localhost/', ['data:text/html,x'])).toBeNull();
    // R1: shortener/redirector links never reach trackUrl (or use up a discovery slot)
    expect(extractUrls('https://amzn.to/abc https://www.google.com/url?q=https://x.example/p https://store.example.com/item/3', ['https://bit.ly/zzz'])).toEqual([
      'https://store.example.com/item/3',
    ]);
  });

  it('AI off or provider failure → null, never a throw', async () => {
    await configure({ provider: null });
    expect(await discoverProducts('tv', await mkUser())).toBeNull();
    await configure();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new Error('boom'));
    expect(await discoverProducts('tv', await mkUser())).toBeNull();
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
