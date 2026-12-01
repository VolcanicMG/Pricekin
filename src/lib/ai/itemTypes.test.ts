import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getToggle, PUT as putToggle } from '@/app/api/admin/ai/item-types/route';
import { createSession } from '@/lib/auth/session';
import { setSecret } from '@/lib/crypto/secrets';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { safeFetch } from '@/lib/net/safeFetch';
import { putAiConfig } from './config';
import { classifyItemTypes, guessItemTypesForItems, ITEM_TYPE_LIMITS, parseItemTypes, setAiItemTypes } from './itemTypes';

vi.mock('@/lib/net/safeFetch', async (orig) => ({ ...(await orig<typeof import('@/lib/net/safeFetch')>()), safeFetch: vi.fn() }));
const fetchMock = vi.mocked(safeFetch);
const answer = (types: unknown) => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ types }) }] }), { status: 200 });

let n = 0;
async function mkUser(role: 'admin' | 'member' = 'member') {
  const [u] = await query<{ id: string }>(
    "insert into users (email, display_name, password_hash, role, status, totp_enabled) values ($1, 'A', 'x', $2, 'active', true) returning id",
    [`it${++n}.${Date.now()}@example.test`, role],
  );
  return u!.id;
}
let admin = '';
beforeEach(async () => {
  fetchMock.mockReset();
  __resetRateLimitsForTests();
  await query('delete from ai_usage');
  admin ||= await mkUser('admin');
  await putAiConfig(admin, '192.0.2.1/32', { provider: 'anthropic', model: 'model-x', dailyPerUser: 100, dailyGlobal: 10_000 });
  await setSecret('ai_key', 'sk-test-item-types', admin);
  await setAiItemTypes(admin, '192.0.2.1/32', false);
});
afterAll(() => pool.end());

describe('parseItemTypes (strict enum)', () => {
  it('keeps allowed types, anything else becomes other', () => {
    expect(parseItemTypes(JSON.stringify({ types: ['toys', 'BOOKS', 'weapons', 7, null, 'other'] }), 6)).toEqual(['toys', 'other', 'other', 'other', 'other', 'other']);
  });
  it.each([
    ['not JSON', 'toys, books'],
    ['wrong length', JSON.stringify({ types: ['toys'] })],
    ['extra key', JSON.stringify({ types: ['toys', 'books'], note: 1 })],
    ['array', JSON.stringify(['toys', 'books'])],
  ])('%s → all other', (_l, text) => {
    expect(parseItemTypes(text, 2)).toEqual(['other', 'other']);
  });
  it('accepts a caller enum (Gifts hub types at merge)', () => {
    expect(parseItemTypes(JSON.stringify({ types: ['experience', 'toys'] }), 2, ['experience'])).toEqual(['experience', 'other']);
  });
});

describe('classifyItemTypes', () => {
  it('is off by default: no provider call, everything other', async () => {
    expect(await classifyItemTypes(['Lego set', 'Novel'], await mkUser())).toEqual(['other', 'other']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('batches ≤20 titles per call, caps calls, validates each batch', async () => {
    await setAiItemTypes(admin, '192.0.2.1/32', true);
    const titles = Array.from({ length: 130 }, (_, i) => `Item ${i} ${'x'.repeat(300)}`);
    fetchMock.mockImplementation(async (_u, o) => {
      const sent = JSON.parse(JSON.parse(String(o!.body)).messages[0].content) as string[];
      expect(sent.length).toBeLessThanOrEqual(ITEM_TYPE_LIMITS.batch);
      expect(sent.every((t) => t.length <= ITEM_TYPE_LIMITS.titleMax)).toBe(true);
      return answer(sent.map((_, i) => (i % 2 ? 'toys' : 'nonsense')));
    });
    const out = await classifyItemTypes(titles, await mkUser());
    expect(fetchMock).toHaveBeenCalledTimes(ITEM_TYPE_LIMITS.batches);
    expect(out).toHaveLength(130);
    expect(out.slice(0, 4)).toEqual(['other', 'toys', 'other', 'toys']);
    expect(out.slice(100).every((t) => t === 'other')).toBe(true); // past the call cap
  });
  it('provider failure → other, never throws; merge hook maps ids', async () => {
    await setAiItemTypes(admin, '192.0.2.1/32', true);
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await guessItemTypesForItems([{ id: 'a', title: 'Lego' }], await mkUser())).toEqual([{ id: 'a', type: 'other' }]);
  });
});

describe('admin toggle route', () => {
  it('admin + step-up only; audited', async () => {
    const member = await mkUser();
    const mk = await createSession(member);
    const ORIGIN = process.env.APP_ORIGIN!;
    const r = (ck: string, method = 'GET', body?: unknown) => new Request('http://x/api/admin/ai/item-types', { method, headers: { cookie: `__Host-pk_session=${ck}`, origin: ORIGIN, 'x-pricekin': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await getToggle(r(mk.token))).status).toBe(404);
    const ad = await createSession(admin);
    expect((await putToggle(r(ad.token, 'PUT', { enabled: true }))).status).toBe(403); // step-up required
    await query('update sessions set step_up_at = now() where user_id = $1', [admin]);
    expect(await (await putToggle(r(ad.token, 'PUT', { enabled: true }))).json()).toEqual({ enabled: true });
    expect((await putToggle(r(ad.token, 'PUT', { enabled: 'yes' }))).status).toBe(400);
    expect(await query("select 1 from audit_log where action = 'ai.item_types'")).not.toHaveLength(0);
  });
});
