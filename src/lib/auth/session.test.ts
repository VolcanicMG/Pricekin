import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { createSession, getSession, hashToken, listSessions, revokeAllSessions, revokeSessionById, rotateSession, sessionCookie } from './session';

afterAll(() => pool.end());

let n = 0;
const user = async () =>
  (await query<{ id: string }>(`insert into users (email, display_name, password_hash, status) values ($1, 'S', 'x', 'active') returning id`, [`s${++n}-${Date.now()}@t.test`]))[0]!.id;
const req = (token?: string, ua?: string) =>
  new Request('https://pricekin.test/api/x', { headers: { ...(token ? { cookie: `a=b; __Host-pk_session=${token}` } : {}), ...(ua ? { 'user-agent': ua } : {}) } });

describe('sessions (H4)', () => {
  it('32-byte token, only the sha256 stored, __Host- cookie with H4 flags, 30 d absolute', async () => {
    const id = await user();
    const s = await createSession(id, { ipPrefix: '192.0.2.1/32', ua: 'x'.repeat(600) });
    expect(Buffer.from(s.token, 'base64url')).toHaveLength(32);
    expect(s.cookie).toBe(`__Host-pk_session=${s.token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`);
    expect(sessionCookie(s.token)).toBe(s.cookie);
    const [row] = await query<{ token_hash: Buffer; days: number; ua: string; ip_prefix: string }>(
      "select token_hash, round(extract(epoch from expires_at - created_at) / 86400)::int as days, ua, ip_prefix from sessions where token_hash = $1",
      [hashToken(s.token)],
    );
    expect(row!.token_hash.equals(hashToken(s.token))).toBe(true);
    expect(row).toMatchObject({ days: 30, ip_prefix: '192.0.2.1/32' });
    expect(row!.ua).toHaveLength(512);
    expect(await getSession(req(s.token))).toMatchObject({ userId: id, role: 'member', totpPending: false, stepUpAt: null });
  });

  it('expires after 7 d idle and at the absolute deadline', async () => {
    const id = await user();
    const idle = await createSession(id);
    await query("update sessions set last_seen_at = now() - interval '7 days 1 minute' where token_hash = $1", [idle.tokenHash]);
    expect(await getSession(req(idle.token))).toBeNull();
    const old = await createSession(id);
    await query("update sessions set expires_at = now() - interval '1 second' where token_hash = $1", [old.tokenHash]);
    expect(await getSession(req(old.token))).toBeNull();
  });

  it('writes last_seen_at at most once per 5 min', async () => {
    const s = await createSession(await user());
    const seen = async () => (await query<{ t: Date }>('select last_seen_at as t from sessions where token_hash = $1', [s.tokenHash]))[0]!.t;
    await query("update sessions set last_seen_at = now() - interval '4 minutes' where token_hash = $1", [s.tokenHash]);
    const before = await seen();
    await getSession(req(s.token));
    expect((await seen()).getTime()).toBe(before.getTime());
    await query("update sessions set last_seen_at = now() - interval '6 minutes' where token_hash = $1", [s.tokenHash]);
    await getSession(req(s.token));
    expect(Date.now() - (await seen()).getTime()).toBeLessThan(60_000);
  });

  it('dies when the user stops being active or changes password', async () => {
    const id = await user();
    const s = await createSession(id);
    await query("update users set status = 'suspended' where id = $1", [id]);
    expect(await getSession(req(s.token))).toBeNull();
    await query("update users set status = 'active' where id = $1", [id]);
    expect(await getSession(req(s.token))).not.toBeNull();
    await query('update users set password_changed_at = clock_timestamp() where id = $1', [id]);
    expect(await getSession(req(s.token))).toBeNull();
  });

  it('rotation replaces the presented session; revoke-all kills every session', async () => {
    const id = await user();
    const a = await createSession(id);
    const b = await rotateSession(req(a.token, 'Firefox'), id, { ipPrefix: '192.0.2.0/32' });
    expect(await getSession(req(a.token))).toBeNull();
    expect(await getSession(req(b.token))).not.toBeNull();
    const c = await createSession(id);
    await revokeAllSessions(id);
    expect(await getSession(req(b.token))).toBeNull();
    expect(await getSession(req(c.token))).toBeNull();
  });

  it('lists own sessions by public id (never the hash) and revokes only own', async () => {
    const id = await user();
    const other = await user();
    const a = await createSession(id, { ua: 'A' });
    await createSession(id, { ua: 'B' });
    const theirs = await createSession(other);
    const list = await listSessions(id, a.tokenHash);
    expect(list).toHaveLength(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(a.tokenHash.toString('hex'));
    const [theirRow] = await query<{ id: string }>('select id from sessions where token_hash = $1', [theirs.tokenHash]);
    expect(await revokeSessionById(id, theirRow!.id)).toBe(false);
    expect(await revokeSessionById(id, list[0]!.id)).toBe(true);
    expect(await listSessions(id, null)).toHaveLength(1);
  });

  it('ignores absent, oversized or foreign cookies', async () => {
    expect(await getSession(req())).toBeNull();
    expect(await getSession(req('x'.repeat(200)))).toBeNull();
    expect(await getSession(req('nope'))).toBeNull();
  });
});
