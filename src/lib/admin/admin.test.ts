import { existsSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as auditGET } from '@/app/api/admin/audit/route';
import { DELETE as inviteDELETE } from '@/app/api/admin/invites/[id]/route';
import { GET as invitesGET, POST as invitesPOST } from '@/app/api/admin/invites/route';
import { POST as pushRotatePOST } from '@/app/api/admin/push/rotate/route';
import { DELETE as pushDELETE, GET as pushGET, POST as pushPOST } from '@/app/api/admin/push/route';
import { DELETE as secretDELETE, PUT as secretPUT } from '@/app/api/admin/secrets/[name]/route';
import { GET as secretsGET } from '@/app/api/admin/secrets/route';
import { GET as settingsGET, PATCH as settingsPATCH } from '@/app/api/admin/settings/route';
import { POST as resetLinkPOST } from '@/app/api/admin/users/[id]/reset-link/route';
import { GET as userGET, PATCH as userPATCH } from '@/app/api/admin/users/[id]/route';
import { GET as usersGET } from '@/app/api/admin/users/route';
import { audit } from '@/lib/audit/audit';
import { DELETE as meDELETE } from '@/app/api/me/route';
import { mintInvite } from '@/lib/auth/invites';
import { __setScryptCostForTests } from '@/lib/auth/password';
import { createSession } from '@/lib/auth/session';
import { pool, query, tx } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { GET as aiModelsGET } from '@/app/api/admin/ai/models/route';
import { GET as aiGET } from '@/app/api/admin/ai/route';
import { POST as aiTestPOST } from '@/app/api/admin/ai/test/route';
import { vapidPublicKey } from '@/lib/notify/push';
import { listAudit } from './auditLog';
import { normalizeRetailer } from './settings';

const ORIGIN = process.env.APP_ORIGIN!;
type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>;
const call = (h: Handler, cookie: string, o: { method?: string; body?: unknown; params?: Record<string, string>; qs?: string } = {}) =>
  h(
    new Request(`${ORIGIN}/api/admin/x${o.qs ?? ''}`, {
      method: o.method ?? 'GET',
      headers: { cookie, 'x-real-ip': '192.0.2.10', ...(o.method && o.method !== 'GET' ? { origin: ORIGIN, 'x-pricekin': '1' } : {}) },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    }),
    { params: Promise.resolve(o.params ?? {}) },
  );
const json = async (r: Response) => r.json() as Promise<Record<string, unknown>>;

let n = 0;
async function mkUser(o: { role?: 'admin' | 'member'; status?: string; totp?: boolean; invitedVia?: Buffer } = {}) {
  const [u] = await query<{ id: string }>(
    `insert into users (email, display_name, password_hash, role, status, totp_enabled, invited_via)
     values ($1, 'User', 'x', $2, $3, $4, $5) returning id`,
    [`a${++n}.${Date.now()}@example.test`, o.role ?? 'member', o.status ?? 'active', o.totp ?? false, o.invitedVia ?? null],
  );
  return u!.id;
}
/** A group 'G' whose owner is its admin member, plus a fresh group invite for it. */
async function groupInvite() {
  const owner = await mkUser();
  const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('G', $1) returning id", [owner]);
  await query("insert into group_members (group_id, user_id, role) values ($1, $2, 'admin')", [g!.id, owner]);
  const { row } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner });
  return { g: g!.id, row, owner };
}
// Wishlist's real joinGroup exists only once the branches are integrated.
const WISHLIST = existsSync(new URL('../wishlist/groups.ts', import.meta.url));
/** A session cookie; `stepUp` stamps a fresh step-up. */
async function cookieFor(id: string, stepUp = true) {
  const s = await createSession(id);
  if (stepUp) await query('update sessions set step_up_at = now() where token_hash = $1', [s.tokenHash]);
  return `__Host-pk_session=${s.token}`;
}
const setPolicy = (p: string) =>
  query("insert into app_settings (key, value) values ('totp_policy', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(p)]);
async function admin() {
  const id = await mkUser({ role: 'admin', totp: true });
  return { id, cookie: await cookieFor(id) };
}

beforeAll(() => __setScryptCostForTests(10));
beforeEach(() => __resetRateLimitsForTests());
afterAll(async () => {
  __setScryptCostForTests();
  await pool.end();
});
vi.spyOn(console, 'log').mockImplementation(() => {});

describe('admin gate (v0.3/H4d)', () => {
  it('404 for members, TOTP only when the policy says so (v0.13), step_up_required on mutations', async () => {
    const member = await cookieFor(await mkUser());
    for (const h of [settingsGET, usersGET, invitesGET, auditGET, secretsGET, pushGET]) expect((await call(h, member)).status).toBe(404);
    const noTotp = await cookieFor(await mkUser({ role: 'admin' }));
    expect((await call(settingsGET, noTotp)).status).toBe(200);
    try {
      await setPolicy('admins');
      expect((await json(await call(settingsGET, noTotp))).error).toMatchObject({ code: 'totp_enroll_required' });
      // A policy-pending member still gets the hidden admin surface's 404, not 403.
      await setPolicy('everyone');
      expect((await call(settingsGET, member)).status).toBe(404);
    } finally {
      await setPolicy('off');
    }
    const fresh = await cookieFor(await mkUser({ role: 'admin', totp: true }), false);
    expect((await call(settingsGET, fresh)).status).toBe(200);
    const r = await call(settingsPATCH, fresh, { method: 'PATCH', body: { registrationMode: 'approval' } });
    expect((await json(r)).error).toMatchObject({ code: 'step_up_required' });
    // N4: secret/AI reads and the AI test are admin + stepUp too.
    for (const [h, method] of [[secretsGET, 'GET'], [aiGET, 'GET'], [aiModelsGET, 'GET'], [aiTestPOST, 'POST']] as const) {
      const res = await call(h as Handler, fresh, { method });
      expect(res.status).toBe(403);
      expect((await json(res)).error).toMatchObject({ code: 'step_up_required' });
    }
  });
});

describe('settings', () => {
  it('registration mode + trusted retailers (hostnames, www stripped, deduped, ≤50), audited', async () => {
    const a = await admin();
    const r = await call(settingsPATCH, a.cookie, {
      method: 'PATCH',
      body: { registrationMode: 'approval', trustedRetailers: ['WWW.Shop.Example.com', 'shop.example.com', 'store.example.co.uk'] },
    });
    expect(await json(r)).toEqual({ registrationMode: 'approval', trustedRetailers: ['shop.example.com', 'store.example.co.uk'], totpPolicy: 'off' });
    expect(await json(await call(settingsGET, a.cookie))).toMatchObject({ registrationMode: 'approval' });
    for (const bad of ['https://shop.example.com', 'shop.example.com:443', 'shop.example.com/p', '203.0.113.5', 'localhost', 'a..b.com', '-x.example.com', '[::1]']) {
      expect(() => normalizeRetailer(bad)).toThrow();
      expect((await call(settingsPATCH, a.cookie, { method: 'PATCH', body: { trustedRetailers: [bad] } })).status).toBe(400);
    }
    // v0.11: exactly one www./m./smile. prefix is stripped (catalog's retailerOf), plus a trailing dot.
    expect(['smile.amazon.com', 'm.Shop.Example.com', 'www.shop.example.com.', 'www.m.shop.example.com'].map(normalizeRetailer)).toEqual([
      'amazon.com', 'shop.example.com', 'shop.example.com', 'm.shop.example.com',
    ]);
    const many = Array.from({ length: 51 }, (_, i) => `s${i}.example.com`);
    expect((await call(settingsPATCH, a.cookie, { method: 'PATCH', body: { trustedRetailers: many } })).status).toBe(400);
    expect((await call(settingsPATCH, a.cookie, { method: 'PATCH', body: { registrationMode: 'open' } })).status).toBe(400);
    const [row] = await query<{ meta: Record<string, unknown> }>("select meta from audit_log where action = 'settings.update' and actor_id = $1", [a.id]);
    expect(row!.meta).toMatchObject({ registrationMode: 'approval' });
    await call(settingsPATCH, a.cookie, { method: 'PATCH', body: { registrationMode: 'invite_only' } });
  });

  it('TOTP policy (v0.13): off by default; an unenrolled admin cannot require it (409); audited', async () => {
    const enrolled = await admin();
    const bare = await cookieFor(await mkUser({ role: 'admin' }));
    try {
      expect(await json(await call(settingsGET, enrolled.cookie))).toMatchObject({ totpPolicy: 'off' });
      for (const p of ['admins', 'everyone']) {
        const r = await call(settingsPATCH, bare, { method: 'PATCH', body: { totpPolicy: p } });
        expect(r.status).toBe(409);
        expect((await json(r)).error).toMatchObject({ code: 'conflict' });
      }
      expect((await call(settingsPATCH, bare, { method: 'PATCH', body: { totpPolicy: 'off' } })).status).toBe(200);
      expect((await call(settingsPATCH, enrolled.cookie, { method: 'PATCH', body: { totpPolicy: 'nope' } })).status).toBe(400);
      expect(await json(await call(settingsPATCH, enrolled.cookie, { method: 'PATCH', body: { totpPolicy: 'admins' } }))).toMatchObject({ totpPolicy: 'admins' });
      const rows = await query<{ meta: Record<string, unknown> }>("select meta from audit_log where action = 'settings.update' and actor_id = $1", [enrolled.id]);
      expect(rows.map((r) => r.meta.twoFactor)).toEqual(['admins']);
      // The unenrolled admin is now enrollment-only, so it can't change anything else.
      expect((await json(await call(settingsPATCH, bare, { method: 'PATCH', body: { totpPolicy: 'off' } }))).error).toMatchObject({ code: 'totp_enroll_required' });
    } finally {
      await setPolicy('off');
    }
  });
});

describe('users', () => {
  it('list shows viaInvite (group + minter) for group-invite pendings', async () => {
    const a = await admin();
    const owner = await mkUser();
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('Fam', $1) returning id", [owner]);
    const { row } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner });
    const p = await mkUser({ status: 'pending', invitedVia: Buffer.from(row.id, 'hex') });
    const list = (await (await call(usersGET, a.cookie)).json()) as { id: string; viaInvite: unknown }[];
    expect(list.find((u) => u.id === p)!.viaInvite).toEqual({ kind: 'group', groupName: 'Fam', createdBy: { id: owner, displayName: 'User' } });
    expect((await call(userGET, a.cookie, { params: { id: p } })).status).toBe(200);
    expect((await call(userGET, a.cookie, { params: { id: 'nope' } })).status).toBe(404);
  });

  it('approve: pending → active; expired pendings refused; group-invite approval goes through joinGroup', async () => {
    const a = await admin();
    const p = await mkUser({ status: 'pending' });
    expect(await json(await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: p }, body: { status: 'active' } }))).toMatchObject({ status: 'active' });
    const old = await mkUser({ status: 'pending' });
    await query("update users set created_at = now() - interval '8 days' where id = $1", [old]);
    expect((await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: old }, body: { status: 'active' } })).status).toBe(409);
    // N3: a revoked group invite still approves the account but no longer grants the group (no joinGroup call).
    const { g, row, owner } = await groupInvite();
    await query("update invites set revoked_at = now() where token_hash = decode($1, 'hex')", [row.id]);
    const gp = await mkUser({ status: 'pending', invitedVia: Buffer.from(row.id, 'hex') });
    expect(await json(await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: gp }, body: { status: 'active' } }))).toMatchObject({ status: 'active' });
    expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [g, gp])).toHaveLength(0);
    expect(await query("select 1 from notifications where user_id = $1 and kind = 'member_joined'", [owner])).toHaveLength(0);
    const [log] = await query<{ meta: Record<string, unknown> }>("select meta from audit_log where action = 'admin.user_approve' and target = $1", [gp]);
    expect(log!.meta).toEqual({ viaGroupInvite: true, joinedGroup: false });
  });

  // joinGroup is wishlist's: real on integration, a fail-closed shim on this branch.
  it.skipIf(!WISHLIST)('group-invite approval joins the group via the real joinGroup (membership + member_joined)', async () => {
    const a = await admin();
    const { g, row, owner } = await groupInvite();
    const gp = await mkUser({ status: 'pending', invitedVia: Buffer.from(row.id, 'hex') });
    expect(await json(await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: gp }, body: { status: 'active' } }))).toMatchObject({ status: 'active' });
    expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [g, gp])).toHaveLength(1);
    const [n] = await query<{ payload: Record<string, unknown> }>("select payload from notifications where user_id = $1 and kind = 'member_joined'", [owner]);
    expect(n!.payload).toMatchObject({ groupId: g, groupName: 'G', member: { id: gp } });
    const [log] = await query<{ meta: Record<string, unknown> }>("select meta from audit_log where action = 'admin.user_approve' and target = $1", [gp]);
    expect(log!.meta).toEqual({ viaGroupInvite: true, joinedGroup: true });
  });

  it('v0.17: approving a pending user needs no step-up (still audited); every other change does', async () => {
    const a = await admin();
    const bare = await cookieFor(a.id, false);
    const patch = (id: string, body: Record<string, string>) => call(userPATCH, bare, { method: 'PATCH', params: { id }, body });
    const p = await mkUser({ status: 'pending' });
    expect(await json(await patch(p, { status: 'active' }))).toMatchObject({ status: 'active' });
    expect(await query("select 1 from audit_log where action = 'admin.user_approve' and target = $1", [p])).toHaveLength(1);
    const rejectMe = await mkUser({ status: 'pending' });
    const active = await mkUser();
    const suspended = await mkUser({ status: 'suspended' });
    for (const [id, body] of [[rejectMe, { status: 'suspended' }], [active, { status: 'suspended' }], [suspended, { status: 'active' }], [active, { role: 'admin' }]] as const) {
      expect((await json(await patch(id, body))).error).toMatchObject({ code: 'step_up_required' });
    }
    expect((await query<{ status: string }>('select status from users where id = $1', [rejectMe]))[0]!.status).toBe('pending');
    expect((await query<{ status: string }>('select status from users where id = $1', [suspended]))[0]!.status).toBe('suspended');
  });

  it('suspend kills sessions and revokes the user invites in one tx with its audit row', async () => {
    const a = await admin();
    const u = await mkUser();
    const c = await cookieFor(u);
    await mintInvite({ kind: 'account', groupId: null, createdBy: u, passwordHash: 'x' });
    const r = await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: u }, body: { status: 'suspended' } });
    expect(await json(r)).toMatchObject({ status: 'suspended' });
    expect(await query('select 1 from sessions where user_id = $1', [u])).toHaveLength(0);
    expect(await query('select 1 from invites where created_by = $1 and revoked_at is null', [u])).toHaveLength(0);
    expect(await query("select 1 from audit_log where action = 'admin.user_suspend' and target = $1", [u])).toHaveLength(1);
    expect((await call(usersGET, c)).status).toBe(401);
    expect(await json(await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: u }, body: { status: 'active' } }))).toMatchObject({ status: 'active' });
  });

  it('role change revokes sessions; no self changes; exactly one field', async () => {
    const a = await admin();
    const u = await mkUser();
    await cookieFor(u);
    expect(await json(await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: u }, body: { role: 'admin' } }))).toMatchObject({ role: 'admin' });
    expect(await query('select 1 from sessions where user_id = $1', [u])).toHaveLength(0);
    expect((await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: a.id }, body: { role: 'member' } })).status).toBe(409);
    expect((await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: a.id }, body: { status: 'suspended' } })).status).toBe(409);
    expect((await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: u }, body: { role: 'member', status: 'active' } })).status).toBe(400);
    expect((await call(userPATCH, a.cookie, { method: 'PATCH', params: { id: u }, body: {} })).status).toBe(400);
  });

  it('reset-link returns a one-time /reset# url and is audited', async () => {
    const a = await admin();
    const u = await mkUser();
    const { url } = (await json(await call(resetLinkPOST, a.cookie, { method: 'POST', params: { id: u } }))) as { url: string };
    expect(url.startsWith(`${ORIGIN}/reset#${u}.`)).toBe(true);
    expect((await call(resetLinkPOST, a.cookie, { method: 'POST', params: { id: await mkUser({ status: 'pending' }) } })).status).toBe(404);
  });
});

describe('v0.27: invite passwords, no step-up to mint, the owner', () => {
  it('mint needs no step-up but needs a password; only an scrypt hash is stored and it is never returned or audited', async () => {
    const id = await mkUser({ role: 'admin', totp: true });
    const watcher = await mkUser({ role: 'admin' });
    const suspendedAdmin = await mkUser({ role: 'admin', status: 'suspended' });
    const noStepUp = await cookieFor(id, false);
    expect((await call(invitesPOST, noStepUp, { method: 'POST', body: {} })).status).toBe(400);
    expect((await call(invitesPOST, noStepUp, { method: 'POST', body: { password: 'short' } })).status).toBe(400);
    const res = await call(invitesPOST, noStepUp, { method: 'POST', body: { password: 'secret-tulip-42' } });
    expect(res.status).toBe(200);
    const text = await res.text();
    const inviteId = (JSON.parse(text) as { invite: { id: string } }).invite.id;
    const [row] = await query<{ password_hash: string }>("select password_hash from invites where token_hash = decode($1, 'hex')", [inviteId]);
    expect(row!.password_hash).toMatch(/^scrypt\$1\$/);
    const list = await (await call(invitesGET, noStepUp)).text();
    const [auditRow] = await query<{ meta: unknown }>("select meta from audit_log where action = 'invite.mint' and target = $1", [inviteId]);
    for (const out of [text, list, JSON.stringify(auditRow)]) {
      expect(out).not.toContain('secret-tulip-42');
      expect(out).not.toContain('scrypt');
      expect(out).not.toMatch(/password/i);
    }
    // revoking still needs a step-up
    expect((await call(inviteDELETE, noStepUp, { method: 'DELETE', params: { id: inviteId } })).status).toBe(403);
    // every other active admin is told (never the minter, never a suspended admin), without the password
    const notes = await query<{ user_id: string; payload: Record<string, unknown> }>(
      "select user_id, payload from notifications where kind = 'invite_minted' and payload->>'inviteId' = $1", [inviteId]);
    expect(notes.map((x) => x.user_id)).toContain(watcher);
    expect(notes.map((x) => x.user_id)).not.toContain(id);
    expect(notes.map((x) => x.user_id)).not.toContain(suspendedAdmin);
    expect(notes.find((x) => x.user_id === watcher)!.payload).toMatchObject({ mintedBy: { id }, maxUses: 1, emailBound: false });
    expect(JSON.stringify(notes)).not.toContain('secret-tulip-42');
  });

  it('the owner can never be made a member, suspended or deleted, even by another stepped-up admin', async () => {
    const owner = await mkUser({ role: 'admin', totp: true });
    // tests share one DB: hand the owner flag to this test's admin
    await query('update users set owner = (id = $1)', [owner]);
    try {
      const other = await admin();
      for (const body of [{ role: 'member' }, { status: 'suspended' }]) {
        const r = await call(userPATCH, other.cookie, { method: 'PATCH', params: { id: owner }, body });
        expect(r.status).toBe(409);
        expect((await json(r)).error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/owner/) });
      }
      expect((await query<{ role: string; status: string }>('select role, status from users where id = $1', [owner]))[0]).toEqual({ role: 'admin', status: 'active' });
      // no takeover through a reset link either
      const reset = await call(resetLinkPOST, other.cookie, { method: 'POST', params: { id: owner } });
      expect(reset.status).toBe(409);
      expect((await json(reset)).error).toMatchObject({ message: expect.stringMatching(/reset-password/) });
      const listed = (await (await call(usersGET, other.cookie)).json()) as { id: string; owner: boolean }[];
      expect(listed.find((u) => u.id === owner)?.owner).toBe(true);
      expect(listed.find((u) => u.id === other.id)?.owner).toBe(false);
      const self = await cookieFor(owner);
      const del = await meDELETE(new Request(`${ORIGIN}/api/me`, { method: 'DELETE', headers: { cookie: self, origin: ORIGIN, 'x-pricekin': '1', 'x-real-ip': '192.0.2.10' } }));
      expect(del.status).toBe(409);
      // the database refuses it too
      await expect(query("update users set role = 'member' where id = $1", [owner])).rejects.toThrow(/users_owner_admin/);
    } finally {
      await query('update users set owner = false where id = $1', [owner]);
    }
  });
});

describe('invites, audit, secrets, push', () => {
  it('mint returns {invite, url} once; list; revoke; second revoke 404', async () => {
    const a = await admin();
    const r = (await json(await call(invitesPOST, a.cookie, { method: 'POST', body: { maxUses: 3, ttlDays: 2, password: 'blue-kettle-9' } }))) as { invite: { id: string; maxUses: number }; url: string };
    expect(r.invite.maxUses).toBe(3);
    expect(r.url).toMatch(new RegExp(`^${ORIGIN}/invite#[\\w-]{43}$`));
    const list = (await (await call(invitesGET, a.cookie)).json()) as { id: string }[];
    expect(list.map((i) => i.id)).toContain(r.invite.id);
    expect(JSON.stringify(list)).not.toContain(r.url.split('#')[1]);
    expect((await call(invitesPOST, a.cookie, { method: 'POST', body: { maxUses: 26, password: 'blue-kettle-9' } })).status).toBe(400);
    expect((await call(inviteDELETE, a.cookie, { method: 'DELETE', params: { id: r.invite.id } })).status).toBe(204);
    expect((await call(inviteDELETE, a.cookie, { method: 'DELETE', params: { id: r.invite.id } })).status).toBe(404);
    expect((await call(inviteDELETE, a.cookie, { method: 'DELETE', params: { id: 'zz' } })).status).toBe(404);
  });

  it('F7: admin invite mint is on the expensive tier (20/h per admin)', async () => {
    const a = await admin();
    for (let i = 0; i < 20; i++) expect((await call(invitesPOST, a.cookie, { method: 'POST', body: { password: 'blue-kettle-9' } })).status).toBe(200);
    const r = await call(invitesPOST, a.cookie, { method: 'POST', body: { password: 'blue-kettle-9' } });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('audit log pages by keyset cursor; bad cursor 400', async () => {
    const a = await admin();
    for (let i = 0; i < 3; i++) await call(invitesPOST, a.cookie, { method: 'POST', body: {} });
    const p1 = (await json(await call(auditGET, a.cookie, { qs: '?limit=2' }))) as { rows: { id: string }[]; nextCursor: string };
    expect(p1.rows).toHaveLength(2);
    const p2 = (await json(await call(auditGET, a.cookie, { qs: `?limit=2&before=${p1.nextCursor}` }))) as { rows: { id: string }[] };
    expect(p2.rows.map((r) => r.id)).not.toContain(p1.rows[0]!.id);
    expect(BigInt(p2.rows[0]!.id) < BigInt(p1.rows[1]!.id)).toBe(true);
    expect((await call(auditGET, a.cookie, { qs: '?before=garbage' })).status).toBe(400);
    const huge = Buffer.from('1|99999999999999999999').toString('base64url');
    expect((await call(auditGET, a.cookie, { qs: `?before=${huge}` })).status).toBe(400);
    const hugeTs = Buffer.from('9999999999999999999|1').toString('base64url');
    expect((await call(auditGET, a.cookie, { qs: `?before=${hugeTs}` })).status).toBe(400);
    expect((await call(auditGET, a.cookie, { qs: '?limit=201' })).status).toBe(400);
  });

  it('N2: rows sharing one transaction timestamp all appear when paged one at a time', async () => {
    const tag = `settings.page_probe_${Date.now()}`;
    await tx(async (c) => {
      for (let i = 0; i < 3; i++) await audit({ action: tag as `settings.${string}`, actorId: null }, c);
    });
    const seen: string[] = [];
    let before: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const p = await listAudit({ before, limit: 1 });
      if (p.rows[0]?.action !== tag) {
        if (seen.length) break;
      } else seen.push(p.rows[0].id);
      if (!p.nextCursor) break;
      before = p.nextCursor;
    }
    expect(seen).toHaveLength(3);
  });

  it('secrets: status only; PUT/DELETE ai_key with step-up, audited without the value; other names 404', async () => {
    const a = await admin();
    const put = await call(secretPUT, a.cookie, { method: 'PUT', params: { name: 'ai_key' }, body: { value: 'sk-admin-secret-value' } });
    expect(put.status).toBe(204);
    const status = await (await call(secretsGET, a.cookie)).text();
    expect(status).not.toContain('sk-admin-secret-value');
    expect(JSON.parse(status)).toContainEqual(expect.objectContaining({ name: 'ai_key', configured: true, source: 'db' }));
    const rows = await query<{ ip_prefix: string }>("select ip_prefix from audit_log where action = 'secret.set' and actor_id = $1", [a.id]);
    expect(rows).toEqual([{ ip_prefix: '192.0.2.10/32' }]);
    expect(JSON.stringify(await query('select meta from audit_log where actor_id = $1', [a.id]))).not.toContain('sk-admin');
    expect((await call(secretPUT, a.cookie, { method: 'PUT', params: { name: 'vapid_private_key' }, body: { value: 'x' } })).status).toBe(404);
    expect((await call(secretDELETE, a.cookie, { method: 'DELETE', params: { name: 'ai_key' } })).status).toBe(204);
  });

  it('push: enable is idempotent, rotate makes a new pair, off keeps the pair and on reuses it (v0.18)', async () => {
    const a = await admin();
    expect(await json(await call(pushGET, a.cookie))).toEqual({ enabled: false, vapidPublicKey: null });
    const k1 = (await json(await call(pushPOST, a.cookie, { method: 'POST' }))).vapidPublicKey as string;
    expect(k1).toMatch(/^[\w-]{80,100}$/);
    expect((await json(await call(pushPOST, a.cookie, { method: 'POST', body: {} }))).vapidPublicKey).toBe(k1);
    const both = await Promise.all([call(pushPOST, a.cookie, { method: 'POST' }), call(pushPOST, a.cookie, { method: 'POST' })]);
    for (const r of both) expect((await json(r)).vapidPublicKey).toBe(k1);
    // rotation moved to its own action; the old body shape is refused, not silently ignored
    expect((await call(pushPOST, a.cookie, { method: 'POST', body: { rotate: true } })).status).toBe(400);
    const k2 = (await json(await call(pushRotatePOST, a.cookie, { method: 'POST' }))).vapidPublicKey;
    expect(k2).not.toBe(k1);
    expect(await json(await call(pushGET, a.cookie))).toEqual({ enabled: true, vapidPublicKey: k2 });

    // a member's device subscription survives off → on: same keys, no re-subscribe
    const m = await mkUser();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${n}-${Date.now()}`;
    await query("insert into push_subscriptions (user_id, endpoint, keys) values ($1, $2, '{}'::jsonb)", [m, endpoint]);
    expect((await call(pushDELETE, a.cookie, { method: 'DELETE' })).status).toBe(204);
    expect(await json(await call(pushGET, a.cookie))).toEqual({ enabled: false, vapidPublicKey: k2 });
    expect(await query("select 1 from app_secrets where name = 'vapid_private_key'")).toHaveLength(1);
    expect(await vapidPublicKey()).toBeNull(); // nothing sends while off
    expect((await call(pushDELETE, a.cookie, { method: 'DELETE' })).status).toBe(204); // idempotent
    expect((await json(await call(pushPOST, a.cookie, { method: 'POST' }))).vapidPublicKey).toBe(k2);
    expect(await vapidPublicKey()).toBe(k2);
    expect(await query('select 1 from push_subscriptions where endpoint = $1', [endpoint])).toHaveLength(1);
  });

  it('v0.18 push: first key generation needs step-up; on/off of an existing pair does not; rotate does; members 404', async () => {
    const id = await mkUser({ role: 'admin', totp: true });
    const fresh = await cookieFor(id, false);
    const stepped = await cookieFor(id);
    await query("delete from app_settings where key = 'push'");
    await query("delete from app_secrets where name = 'vapid_private_key'");
    const first = await call(pushPOST, fresh, { method: 'POST' });
    expect(first.status).toBe(403);
    expect(((await json(first)).error as { code: string }).code).toBe('step_up_required');
    expect(await query("select 1 from app_secrets where name = 'vapid_private_key'")).toHaveLength(0);
    const k = (await json(await call(pushPOST, stepped, { method: 'POST' }))).vapidPublicKey;
    expect((await call(pushDELETE, fresh, { method: 'DELETE' })).status).toBe(204);
    expect((await json(await call(pushPOST, fresh, { method: 'POST' }))).vapidPublicKey).toBe(k);
    const rotate = await call(pushRotatePOST, fresh, { method: 'POST' });
    expect(rotate.status).toBe(403);
    expect(((await json(rotate)).error as { code: string }).code).toBe('step_up_required');
    expect((await call(pushDELETE, fresh, { method: 'DELETE' })).status).toBe(204);
    const member = await cookieFor(await mkUser());
    for (const [h, method] of [[pushPOST, 'POST'], [pushRotatePOST, 'POST'], [pushDELETE, 'DELETE']] as const) {
      expect((await call(h, member, { method })).status).toBe(404);
    }
  });

});
