import { createECDH, randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pushRoute from '@/app/api/notifications/push-subscribe/route';
import * as readRoute from '@/app/api/notifications/read/route';
import * as notificationsRoute from '@/app/api/notifications/route';
import * as vapidRoute from '@/app/api/notifications/vapid-key/route';
import { pool, query } from '@/lib/db';
import { call, user } from '@/lib/wishlist/testkit';
import { notifyMany } from './notify';
import { isAllowedEndpoint, pushText, sendPush } from './push';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('undici', async (orig) => ({ ...(await orig<typeof import('undici')>()), fetch: fetchMock }));
vi.mock('@/lib/net/safeFetch', () => ({ getVettedDispatcher: () => 'vetted-dispatcher' }));
const vapid = vi.hoisted(() => ({ privateKey: '' }));
vi.mock('@/lib/crypto/secrets', () => ({ getSecret: async (n: string) => (n === 'vapid_private_key' ? vapid.privateKey : null) }));

afterAll(() => pool.end());
beforeEach(() => fetchMock.mockReset());

/** A real browser-shaped subscription (65-byte P-256 point, 16-byte auth). */
const sub = (endpoint: string) => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  return { endpoint, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
};
const fcm = () => `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString('hex')}`;
const subscribe = (u: Awaited<ReturnType<typeof user>>, b: unknown) => call(pushRoute.POST, u, { body: b });

describe('N1 push subscriptions', () => {
  it('allowlists https:443 push hosts only', () => {
    expect(isAllowedEndpoint('https://fcm.googleapis.com/fcm/send/x')).toBe(true);
    expect(isAllowedEndpoint('https://web.push.apple.com/x')).toBe(true);
    expect(isAllowedEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isAllowedEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedEndpoint('https://evil.example/x')).toBe(false);
    expect(isAllowedEndpoint('https://push.apple.com.evil.example/x')).toBe(false);
    expect(isAllowedEndpoint('https://169.254.169.254/x')).toBe(false);
  });

  it('validates keys, caps at 10, and a foreign endpoint is a silent no-op', async () => {
    const a = await user();
    const b = await user();
    const good = sub(fcm());
    expect((await subscribe(a, { ...good, keys: { ...good.keys, auth: 'AAAA' } })).status).toBe(400);
    expect((await subscribe(a, { ...good, endpoint: 'https://evil.example/x' })).status).toBe(400);
    expect((await subscribe(a, good)).status).toBe(204);
    const hijack = await subscribe(b, sub(good.endpoint));
    expect(hijack.status).toBe(204);
    const [row] = await query<{ user_id: string; keys: { p256dh: string } }>('select user_id, keys from push_subscriptions where endpoint = $1', [good.endpoint]);
    expect(row).toMatchObject({ user_id: a.id, keys: { p256dh: good.keys.p256dh } });

    for (let i = 0; i < 9; i++) expect((await subscribe(a, sub(fcm()))).status).toBe(204);
    expect((await subscribe(a, sub(fcm()))).status).toBe(409);
    expect((await call(pushRoute.DELETE, b, { method: 'DELETE', body: { endpoint: good.endpoint } })).status).toBe(204);
    expect(await query('select 1 from push_subscriptions where endpoint = $1', [good.endpoint])).toHaveLength(1);
  });

  it('vapid-key 404s until platform stores it', async () => {
    const a = await user();
    expect((await call(vapidRoute.GET, a)).status).toBe(404);
  });

  it('sends encrypted push through the vetted dispatcher, no redirects; 410 deletes the subscription', async () => {
    const k = createECDH('prime256v1');
    k.generateKeys();
    vapid.privateKey = k.getPrivateKey().toString('base64url');
    await query(
      `insert into app_settings (key, value) values ('push', $1) on conflict (key) do update set value = excluded.value`,
      [JSON.stringify({ vapidPublicKey: k.getPublicKey().toString('base64url') })],
    );
    const a = await user();
    const keep = sub(fcm());
    const gone = sub(fcm());
    await subscribe(a, keep);
    await subscribe(a, gone);
    await notifyMany(pool, [a.id], 'member_joined', { groupId: '00000000-0000-4000-8000-000000000000', groupName: 'Fam', member: { id: a.id, displayName: 'Zed' } });
    const [n] = await query<{ id: string }>(`select id from notifications where user_id = $1`, [a.id]);
    const [job] = await query(`select 1 from jobs where kind = 'notify.push' and payload->>'id' = $1`, [n!.id]);
    expect(job).toBeDefined();

    fetchMock.mockImplementation(async (url: string) => new Response(null, { status: url === gone.endpoint ? 410 : 201 }));
    await sendPush(n!.id, new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', dispatcher: 'vetted-dispatcher' });
    expect(init.headers['Content-Encoding']).toBe('aes128gcm');
    expect(init.headers.Authorization).toMatch(/^vapid t=/);
    expect(await query('select endpoint from push_subscriptions where user_id = $1', [a.id])).toEqual([{ endpoint: keep.endpoint }]);
    expect((await call(vapidRoute.GET, a)).json.publicKey).toBe(k.getPublicKey().toString('base64url'));
  });

  it('push text is plain and capped', () => {
    const t = pushText({ kind: 'price_drop', payload: { productId: 'p', title: 'x'.repeat(500), listingId: 'l', retailer: 'r', cents: 1, previousCents: 2, targetCents: null } });
    expect(t.length).toBeLessThanOrEqual(200);
    expect(pushText({ kind: 'approval_needed', payload: { userId: 'u', email: 'secret@x', displayName: 'n' } })).not.toContain('secret@x');
  });
});

describe('notifications inbox', () => {
  it('lists newest first and marks read', async () => {
    const a = await user();
    await notifyMany(pool, [a.id], 'item_removed', { itemId: 'i1', title: 'One' });
    await notifyMany(pool, [a.id], 'item_removed', { itemId: 'i2', title: 'Two' });
    const list = (await call(notificationsRoute.GET, a)).json;
    expect(list.map((n: { payload: { title: string } }) => n.payload.title)).toEqual(['Two', 'One']);
    expect((await call(readRoute.POST, a, { body: { ids: [list[0].id] } })).status).toBe(204);
    expect((await call(notificationsRoute.GET, a)).json.map((n: { readAt: string | null }) => n.readAt !== null)).toEqual([true, false]);
    expect((await call(readRoute.POST, a, { body: {} })).status).toBe(400);
    expect((await call(readRoute.POST, a, { body: { all: true } })).status).toBe(204);
    expect((await call(notificationsRoute.GET, a)).json.every((n: { readAt: string | null }) => n.readAt)).toBe(true);
  });
});
