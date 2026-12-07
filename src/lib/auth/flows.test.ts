import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as secretsGET } from '@/app/api/admin/secrets/route';
import { PATCH as settingsPATCH } from '@/app/api/admin/settings/route';
import { POST as redeemPOST } from '@/app/api/invites/redeem/route';
import { POST as loginPOST } from '@/app/api/auth/login/route';
import { POST as logoutPOST } from '@/app/api/auth/logout/route';
import { POST as passwordPOST } from '@/app/api/auth/password/route';
import { POST as recoveryPOST } from '@/app/api/auth/recovery/route';
import { POST as recoveryCodesPOST } from '@/app/api/auth/recovery-codes/route';
import { POST as signupPOST } from '@/app/api/auth/signup/route';
import { POST as stepUpPOST } from '@/app/api/auth/step-up/route';
import { DELETE as totpDELETE, POST as totpPOST } from '@/app/api/auth/totp/route';
import { DELETE as meDELETE, GET as meGET, PATCH as mePATCH } from '@/app/api/me/route';
import { GET as sessionsGET } from '@/app/api/me/sessions/route';
import { DELETE as sessionDELETE } from '@/app/api/me/sessions/[id]/route';
import { POST as setupPOST } from '@/app/api/setup/route';
import { GET as setupStatusGET } from '@/app/api/setup/status/route';
import { audit } from '@/lib/audit/audit';
import { pool, query, tx } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { issueResetToken } from './account';
import { assertUserUnchanged } from './stepup';
import { hashInvite, mintInvite } from './invites';
import { __setScryptCostForTests, hashPassword } from './password';
import { createSession } from './session';
import { ensureSetupToken } from './setup';
import { sweepPlatform } from './sweep';
import { base32Decode, currentStep, hotp } from './totp';

const ORIGIN = process.env.APP_ORIGIN!;
const PW = 'violet-tram-41-orbit';
const INVITE_PW = 'garden-gnome-77';
let ipN = 0;
let ip = '';

/** A JSON request through the CSRF gate, from this test's IP. */
function rq(body?: unknown, cookie?: string, method = 'POST'): Request {
  return new Request(`${ORIGIN}/api/x`, {
    method,
    headers: { origin: ORIGIN, 'x-pricekin': '1', 'x-real-ip': ip, 'user-agent': 'vitest', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const get = (cookie?: string) => new Request(`${ORIGIN}/api/x`, { headers: { 'x-real-ip': ip, ...(cookie ? { cookie } : {}) } });
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

let n = 0;
const fresh = () => `u${++n}.${Date.now()}@example.test`;
async function mkUser(o: { role?: 'admin' | 'member'; status?: string; email?: string } = {}) {
  const email = o.email ?? fresh();
  const [u] = await query<{ id: string }>(
    "insert into users (email, display_name, password_hash, role, status) values ($1, 'Pat', $2, $3, $4) returning id",
    [email, await hashPassword(PW), o.role ?? 'member', o.status ?? 'active'],
  );
  return { id: u!.id, email };
}
async function signIn(email: string, extra: Record<string, string> = {}) {
  const res = await loginPOST(rq({ email, password: PW, ...extra }));
  expect(res.status).toBe(200);
  return cookieOf(res);
}
// Wishlist's real joinGroup exists only once the branches are integrated.
const WISHLIST = existsSync(new URL('../wishlist/groups.ts', import.meta.url));
const setMode = (m: string) => query("update app_settings set value = $1 where key = 'registration_mode'", [JSON.stringify(m)]);

beforeAll(() => __setScryptCostForTests(10));
beforeEach(() => {
  __resetRateLimitsForTests();
  ip = `198.18.${Math.floor(++ipN / 250)}.${ipN % 250}`;
});
afterAll(async () => {
  __setScryptCostForTests();
  await pool.end();
});
vi.spyOn(console, 'log').mockImplementation(() => {});

describe('first run (Access model)', () => {
  let dir = '';
  beforeAll(async () => {
    // Empty users: clear what other files left (children first).
    for (const t of ['grabs', 'gift_claims', 'reveal_requests', 'item_groups', 'items', 'group_members', 'groups', 'invites', 'users']) await query(`delete from ${t}`);
    dir = mkdtempSync(path.join(tmpdir(), 'pk-run-'));
    process.env.PRICEKIN_RUN_DIR = dir;
  });
  afterAll(() => {
    delete process.env.PRICEKIN_RUN_DIR;
  });

  it('status says setup is needed; login and signup 404 until then', async () => {
    expect(await (await setupStatusGET(get())).json()).toEqual({ needsSetup: true });
    expect((await loginPOST(rq({ email: 'a@b.test', password: PW }))).status).toBe(404);
    expect((await signupPOST(rq({ email: 'a@b.test', displayName: 'A', password: PW }))).status).toBe(404);
  });

  it('writes a 0600 token file; two concurrent setups create exactly one admin; the token dies on use', async () => {
    const token = (await ensureSetupToken(dir))!;
    const file = path.join(dir, 'setup-token');
    expect(readFileSync(file, 'utf8').trim()).toBe(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);

    expect((await setupPOST(rq({ token: 'wrong', email: 'x@admin.test', displayName: 'X', password: PW }))).status).toBe(401);
    const [a, b] = await Promise.all([
      setupPOST(rq({ token, email: 'one@admin.test', displayName: 'One', password: PW })),
      setupPOST(rq({ token, email: 'two@admin.test', displayName: 'Two', password: PW })),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    const admins = await query<{ role: string; status: string; owner: boolean }>('select role, status, owner from users');
    expect(admins).toEqual([{ role: 'admin', status: 'active', owner: true }]); // v0.27: the first admin is the owner
    expect(existsSync(file)).toBe(false);
    expect(await (await setupStatusGET(get())).json()).toEqual({ needsSetup: false });

    // v0.13: TOTP is optional by default, so the setup session is a full one (no forced enrollment).
    const cookie = cookieOf(a.status === 200 ? a : b);
    expect(await (await meGET(get(cookie))).json()).toMatchObject({ role: 'admin', totpPending: false, totpEnabled: false });
    expect((await sessionsGET(get(cookie))).status).toBe(200);
    // Enrolling later from Account needs a step-up, which is password-only without TOTP.
    expect(await code(await totpPOST(rq(undefined, cookie)))).toBe('step_up_required');
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, cookie)));
    const enroll = await totpPOST(rq(undefined, up));
    expect(enroll.status).toBe(200);
    const { secret, otpauthUri } = (await enroll.json()) as { secret: string; otpauthUri: string };
    expect(otpauthUri).toContain(`secret=${secret}`);
    const done = await totpPOST(rq({ code: hotp(base32Decode(secret), currentStep()) }, up));
    expect(done.status).toBe(200);
    expect(((await done.json()) as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
    expect((await meGET(get(up))).status).toBe(401); // TOTP change revoked the old session
    expect((await sessionsGET(get(cookieOf(done)))).status).toBe(200);

    // Re-running the boot hook after setup writes nothing.
    expect(await ensureSetupToken(dir)).toBeNull();
    expect((await query<{ action: string }>("select action from audit_log where action = 'setup.complete'")).length).toBe(1);
  });
});

describe('login (H3/H3b/H4c)', () => {
  it('generic 401 for wrong password, unknown, pending, suspended; success rotates the session', async () => {
    const u = await mkUser();
    const msgs = new Set<string>();
    for (const body of [
      { email: u.email, password: 'wrong-password-123' },
      { email: fresh(), password: PW },
      { email: (await mkUser({ status: 'pending' })).email, password: PW },
      { email: (await mkUser({ status: 'suspended' })).email, password: PW },
    ]) {
      const res = await loginPOST(rq(body));
      expect(res.status).toBe(401);
      msgs.add(JSON.stringify(await res.json()));
    }
    expect(msgs.size).toBe(1);
    const c1 = await signIn(u.email);
    const res = await loginPOST(rq({ email: u.email, password: PW }, c1));
    expect((await meGET(get(c1))).status).toBe(401); // old session rotated away
    expect((await meGET(get(cookieOf(res)))).status).toBe(200);
  });

  it('locks (account, IP) after 5 fails with 423 before hashing; other prefixes only wait', async () => {
    const u = await mkUser();
    for (let i = 0; i < 5; i++) await loginPOST(rq({ email: u.email, password: 'wrong-password-123' }));
    const locked = await loginPOST(rq({ email: u.email, password: PW }));
    expect(locked.status).toBe(423);
    expect(locked.headers.get('retry-after')).toBeTruthy();
    ip = '192.0.2.200';
    // Another prefix is never hard-locked, only held off by the account-wide delay (early 429, P8-1).
    expect((await loginPOST(rq({ email: u.email, password: PW }))).status).toBe(429);
    await query("update login_throttle set updated_at = now() - interval '1 minute' where key = $1", [`a:${u.id}`]);
    expect((await loginPOST(rq({ email: u.email, password: PW }))).status).toBe(200);
  });

  it('TOTP users: missing/bad code → 401 totp_code_required; codes are single-use; recovery login works once', async () => {
    const u = await mkUser();
    const c = cookieOf(await stepUpPOST(rq({ password: PW }, await signIn(u.email))));
    const { secret } = (await (await totpPOST(rq(undefined, c))).json()) as { secret: string };
    const key = base32Decode(secret);
    const done = await totpPOST(rq({ code: hotp(key, currentStep()) }, c));
    const { recoveryCodes } = (await done.json()) as { recoveryCodes: string[] };

    expect(await code(await loginPOST(rq({ email: u.email, password: PW })))).toBe('totp_code_required');
    expect(await code(await loginPOST(rq({ email: u.email, password: PW, code: '000000' })))).toBe('totp_code_required');
    // The enrollment code is consumed; the next step works once.
    expect((await loginPOST(rq({ email: u.email, password: PW, code: hotp(key, currentStep()) }))).status).toBe(401);
    const next = hotp(key, currentStep() + 1);
    expect((await loginPOST(rq({ email: u.email, password: PW, code: next }))).status).toBe(200);
    ip = '192.0.2.201';
    expect((await loginPOST(rq({ email: u.email, password: PW, code: next }))).status).toBe(401);

    expect((await recoveryPOST(rq({ email: u.email, password: PW, recoveryCode: recoveryCodes[0] }))).status).toBe(200);
    expect((await recoveryPOST(rq({ email: u.email, password: PW, recoveryCode: recoveryCodes[0] }))).status).toBe(401);
  });

  it('an admin without TOTP gets a full session while the policy is off (v0.13)', async () => {
    const a = await mkUser({ role: 'admin' });
    const c = await signIn(a.email);
    expect(await (await meGET(get(c))).json()).toMatchObject({ role: 'admin', totpPending: false, totpEnabled: false });
    expect((await sessionsGET(get(c))).status).toBe(200);
  });
});

describe('step-up (H4d)', () => {
  it('stamps step_up_at; stepUp routes need it within 5 min; failures count toward lockout', async () => {
    const u = await mkUser();
    const c = await signIn(u.email);
    expect(await code(await recoveryCodesPOST(rq(undefined, c)))).toBe('step_up_required');
    expect(await code(await stepUpPOST(rq({ password: 'wrong-password-123' }, c)))).toBe('step_up_required');
    const up = await stepUpPOST(rq({ password: PW }, c));
    expect(up.status).toBe(204);
    // Step-up rotates the token (H4): the old cookie is dead, the new one carries the step-up.
    const c2 = cookieOf(up);
    expect((await meGET(get(c))).status).toBe(401);
    expect((await recoveryCodesPOST(rq(undefined, c2))).status).toBe(400); // passes the gate; TOTP is off
    await query("update sessions set step_up_at = now() - interval '6 minutes' where user_id = $1", [u.id]);
    expect(await code(await recoveryCodesPOST(rq(undefined, c2)))).toBe('step_up_required');
    for (let i = 0; i < 5; i++) await stepUpPOST(rq({ password: 'wrong-password-123' }, c2));
    expect((await stepUpPOST(rq({ password: PW }, c2))).status).toBe(423);
  });

  it('starting TOTP enrollment always needs a fresh step-up', async () => {
    const u = await mkUser();
    const c = await signIn(u.email);
    expect(await code(await totpPOST(rq(undefined, c)))).toBe('step_up_required');
  });

});

describe('TOTP policy (v0.13)', () => {
  const setPolicy = (p: string) =>
    query("insert into app_settings (key, value) values ('totp_policy', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(p)]);
  afterEach(() => setPolicy('off'));
  /** Enrolls TOTP from a signed-in cookie (password-only step-up first). @returns The new cookie and the TOTP key. */
  async function enroll(cookie: string) {
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, cookie)));
    const { secret } = (await (await totpPOST(rq(undefined, up))).json()) as { secret: string };
    const key = base32Decode(secret);
    const done = await totpPOST(rq({ code: hotp(key, currentStep()) }, up));
    expect(done.status).toBe(200);
    return { cookie: cookieOf(done), key };
  }

  it('each policy value enforces per role on live sessions (no re-login), and at login', async () => {
    const m = await mkUser();
    const a = await mkUser({ role: 'admin' });
    const mc = await signIn(m.email);
    const ac = await signIn(a.email);
    const status = async (c: string) => (await sessionsGET(get(c))).status;
    expect([await status(mc), await status(ac)]).toEqual([200, 200]);

    await setPolicy('admins');
    expect(await status(mc)).toBe(200);
    expect(await code(await sessionsGET(get(ac)))).toBe('totp_enroll_required');
    expect(await (await meGET(get(ac))).json()).toMatchObject({ totpPending: true, totpEnabled: false }); // account basics still work

    await setPolicy('everyone');
    expect(await code(await sessionsGET(get(mc)))).toBe('totp_enroll_required');
    expect(await code(await sessionsGET(get(ac)))).toBe('totp_enroll_required');
    const fresh = await signIn(m.email); // login itself succeeds; the session is enrollment-only
    expect(await (await meGET(get(fresh))).json()).toMatchObject({ totpPending: true });

    await setPolicy('off');
    expect([await status(mc), await status(ac)]).toEqual([200, 200]);
  });

  it('a covered user must step up (password only) to enroll, then gets a full session; logout works while pending', async () => {
    await setPolicy('everyone');
    const u = await mkUser();
    const c = await signIn(u.email);
    expect(await code(await totpPOST(rq(undefined, c)))).toBe('step_up_required');
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, c)));
    const begin = await totpPOST(rq(undefined, up));
    expect(begin.status).toBe(200);
    const { secret } = (await begin.json()) as { secret: string };
    const done = await totpPOST(rq({ code: hotp(base32Decode(secret), currentStep()) }, up));
    expect((await sessionsGET(get(cookieOf(done)))).status).toBe(200);
    const other = await mkUser();
    const oc = await signIn(other.email);
    expect((await logoutPOST(rq(undefined, oc))).status).toBe(204);
    expect((await meGET(get(oc))).status).toBe(401);
  });

  it('a stolen pending cookie with a stale step-up cannot begin enrollment', async () => {
    await setPolicy('everyone');
    const u = await mkUser();
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, await signIn(u.email))));
    await query("update sessions set step_up_at = now() - interval '6 minutes' where user_id = $1", [u.id]);
    expect(await code(await totpPOST(rq(undefined, up)))).toBe('step_up_required');
    expect(await query('select 1 from users where id = $1 and totp_secret_enc is not null', [u.id])).toHaveLength(0);
  });

  it('GET /api/me reports totpRequired from the policy', async () => {
    const m = await mkUser();
    const c = await signIn(m.email);
    expect(await (await meGET(get(c))).json()).toMatchObject({ totpRequired: false });
    await setPolicy('admins');
    expect(await (await meGET(get(c))).json()).toMatchObject({ totpRequired: false });
    await setPolicy('everyone');
    expect(await (await meGET(get(c))).json()).toMatchObject({ totpRequired: true });
  });

  it('disable is allowed unless the policy covers the role', async () => {
    const m = await mkUser();
    const a = await mkUser({ role: 'admin' });
    /** Enrolls, then steps up with password + the next TOTP step (the enrollment step is consumed). */
    const steppedUp = async (email: string) => {
      const e = await enroll(await signIn(email));
      return cookieOf(await stepUpPOST(rq({ password: PW, totp: hotp(e.key, currentStep() + 1) }, e.cookie)));
    };
    const mc = await steppedUp(m.email);
    const ac = await steppedUp(a.email);
    const del = (c: string) => totpDELETE(rq(undefined, c, 'DELETE'));
    await setPolicy('everyone');
    expect(await code(await del(mc))).toBe('totp_required');
    await setPolicy('admins');
    expect(await code(await del(ac))).toBe('totp_required');
    expect((await del(mc)).status).toBe(204);
    await setPolicy('off');
    expect((await del(ac)).status).toBe(204);
    expect(await query('select 1 from users where id = any($1) and totp_enabled', [[m.id, a.id]])).toHaveLength(0);
    expect(await query("select 1 from audit_log where action = 'auth.totp_disable' and target = any($1)", [[m.id, a.id]])).toHaveLength(2);
  });

  it('step-up: password-only without TOTP (admin routes work); an enrolled user still needs the code with the policy off', async () => {
    const a = await mkUser({ role: 'admin' });
    const c = await signIn(a.email);
    expect(await code(await secretsGET(get(c)))).toBe('step_up_required');
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, c)));
    expect((await secretsGET(get(up))).status).toBe(200);
    expect((await settingsPATCH(rq({ registrationMode: 'invite_only' }, up, 'PATCH'))).status).toBe(200);
    const m = await mkUser();
    const { cookie } = await enroll(await signIn(m.email));
    const res = await stepUpPOST(rq({ password: PW }, cookie));
    expect(res.status).toBe(403);
    expect(await code(res)).toBe('step_up_required');
  });
});

describe('signup + invites (Access model)', () => {
  it('invite_only: no token → invalid_invite; account invite → active + session, single use', async () => {
    await setMode('invite_only');
    const admin = await mkUser({ role: 'admin' });
    expect(await code(await signupPOST(rq({ email: fresh(), displayName: 'N', password: PW })))).toBe('invalid_invite');
    const { token } = await mintInvite({ kind: 'account', groupId: null, createdBy: admin.id, passwordHash: await hashPassword(INVITE_PW) });
    const redeem = await redeemPOST(rq({ token }));
    expect(await redeem.json()).toEqual({ kind: 'account', needsAccount: true, needsPassword: true });
    const res = await signupPOST(rq({ email: fresh(), displayName: 'New', password: PW, inviteToken: token, invitePassword: INVITE_PW }));
    expect(await res.clone().json()).toEqual({ status: 'active' });
    expect((await meGET(get(cookieOf(res)))).status).toBe(200);
    expect(await code(await signupPOST(rq({ email: fresh(), displayName: 'N', password: PW, inviteToken: token, invitePassword: INVITE_PW })))).toBe('invalid_invite');
    expect(await code(await redeemPOST(rq({ token })))).toBe('invalid_invite');
    expect(await code(await signupPOST(rq({ email: fresh(), displayName: 'N', password: 'password1234', inviteToken: token })))).toBe('bad_request');
  });

  it('group invite → pending with invited_via, no session; signed-in join goes through joinGroup', async () => {
    const owner = await mkUser();
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('Family', $1) returning id", [owner.id]);
    const { token, row } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner.id, maxUses: 3 });
    expect(row).toMatchObject({ kind: 'group', groupName: 'Family', maxUses: 3, uses: 0 });
    expect(await (await redeemPOST(rq({ token }))).json()).toEqual({ kind: 'group', groupName: 'Family', needsAccount: true });
    const email = fresh();
    const res = await signupPOST(rq({ email, displayName: 'Kid', password: PW, inviteToken: token }));
    expect(await res.json()).toEqual({ status: 'pending' });
    expect(res.headers.get('set-cookie')).toBeNull();
    const [u] = await query<{ status: string; invited_via: Buffer }>('select status, invited_via from users where email = $1', [email]);
    expect(u!.status).toBe('pending');
    expect(u!.invited_via.toString('hex')).toBe(row.id);
    expect((await loginPOST(rq({ email, password: PW }))).status).toBe(401);
  });

  // joinGroup is wishlist's: real on integration, a fail-closed shim on this branch.
  it.skipIf(!WISHLIST)('signed-in redeem of a group invite joins via the real joinGroup (membership + member_joined)', async () => {
    const owner = await mkUser();
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('Family', $1) returning id", [owner.id]);
    await query("insert into group_members (group_id, user_id, role) values ($1, $2, 'admin')", [g!.id, owner.id]);
    const { token, row } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner.id, maxUses: 3 });
    const member = await mkUser();
    expect(await (await redeemPOST(rq({ token }, await signIn(member.email)))).json()).toEqual({ kind: 'group', groupName: 'Family', needsAccount: false });
    expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [g!.id, member.id])).toHaveLength(1);
    const [n] = await query<{ payload: Record<string, unknown> }>("select payload from notifications where user_id = $1 and kind = 'member_joined'", [owner.id]);
    expect(n!.payload).toMatchObject({ groupId: g!.id, groupName: 'Family', member: { id: member.id } });
    const [inv] = await query<{ uses: number }>('select uses from invites where token_hash = decode($1, $2)', [row.id, 'hex']);
    expect(inv!.uses).toBe(1);
  });

  it('approval mode: pending, ≤50 live pending (older than 7 d do not count), taken emails answer the same', async () => {
    await setMode('approval');
    await query("delete from users where status = 'pending'");
    const taken = await mkUser();
    expect(await (await signupPOST(rq({ email: taken.email, displayName: 'Dup', password: PW }))).json()).toEqual({ status: 'pending' });
    await query(
      `insert into users (email, display_name, password_hash, status) select 'p' || g || '.' || $1 || '@x.test', 'P', 'x', 'pending' from generate_series(1, 50) g`,
      [Date.now()],
    );
    expect(await code(await signupPOST(rq({ email: fresh(), displayName: 'N', password: PW })))).toBe('conflict');
    await query("update users set created_at = now() - interval '8 days' where status = 'pending' and email like 'p1.%'");
    expect(await (await signupPOST(rq({ email: fresh(), displayName: 'N', password: PW }))).json()).toEqual({ status: 'pending' });
    await setMode('invite_only');
  });
});

describe('v0.27 invite passwords', () => {
  async function accountInvite() {
    const admin = await mkUser({ role: 'admin' });
    return (await mintInvite({ kind: 'account', groupId: null, createdBy: admin.id, maxUses: 3, passwordHash: await hashPassword(INVITE_PW) })).token;
  }
  const signupWith = (token: string, invitePassword?: string) =>
    signupPOST(rq({ email: fresh(), displayName: 'New', password: PW, inviteToken: token, ...(invitePassword === undefined ? {} : { invitePassword }) }));

  it('missing → 400; wrong → generic invalid_invite and the invite stays usable; right → active account', async () => {
    await setMode('invite_only');
    const token = await accountInvite();
    expect(await code(await signupWith(token))).toBe('bad_request');
    expect(await code(await signupWith(token, 'nope-nope-nope'))).toBe('invalid_invite');
    const [inv] = await query<{ uses: number; failed_attempts: number; revoked_at: Date | null }>(
      'select uses, failed_attempts, revoked_at from invites where token_hash = $1', [hashInvite(token)]);
    expect(inv).toEqual({ uses: 0, failed_attempts: 1, revoked_at: null });
    const ok = await signupWith(token, INVITE_PW);
    expect(await ok.clone().json()).toEqual({ status: 'active' });
    expect((await meGET(get(cookieOf(ok)))).status).toBe(200);
    // the right password resets the wrong-password count and clears this invite's lockout counters
    expect((await query<{ failed_attempts: number }>('select failed_attempts from invites where token_hash = $1', [hashInvite(token)]))[0]!.failed_attempts).toBe(0);
    expect(await query('select 1 from login_throttle where key like $1', [`%inv:${hashInvite(token).toString('hex')}%`])).toHaveLength(0);
  });

  it('pasted edge whitespace is ignored, and several people can use one invite in a row', async () => {
    await setMode('invite_only');
    const token = await accountInvite();
    for (const pw of [`  ${INVITE_PW}\n`, INVITE_PW, `${INVITE_PW} `]) expect(await (await signupWith(token, pw)).clone().json()).toEqual({ status: 'active' });
  });

  it('wrong passwords lock out like logins (H3b), and the 10th wrong one revokes the invite', async () => {
    const token = await accountInvite();
    for (let i = 0; i < 5; i++) expect(await code(await signupWith(token, `wrong-${i}-guess`))).toBe('invalid_invite');
    // hard lock for this invite + IP prefix, even with the right password
    expect((await signupWith(token, INVITE_PW)).status).toBe(423);
    await query('update invites set failed_attempts = 9 where token_hash = $1', [hashInvite(token)]);
    await query('delete from login_throttle where key like $1', [`%inv:${hashInvite(token).toString('hex')}%`]);
    expect(await code(await signupWith(token, 'one-more-guess'))).toBe('invalid_invite');
    expect((await query<{ revoked: boolean }>('select revoked_at is not null as revoked from invites where token_hash = $1', [hashInvite(token)]))[0]!.revoked).toBe(true);
    expect(await code(await signupWith(token, INVITE_PW))).toBe('invalid_invite');
  });

  it('an account invite with no password is never redeemable, and the database refuses a live one', async () => {
    const admin = await mkUser({ role: 'admin' });
    await expect(mintInvite({ kind: 'account', groupId: null, createdBy: admin.id })).rejects.toThrow(/invites_account_password/);
    // group invites carry no password (their sign-ups are pending admin approval)
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('NoPw', $1) returning id", [admin.id]);
    const { token } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: admin.id });
    expect(await (await redeemPOST(rq({ token }))).json()).toEqual({ kind: 'group', groupName: 'NoPw', needsAccount: true });
  });
});

describe('pending caps (P8-4)', () => {
  it('group-invite pendings: ≤10 live per inviter, and they count toward the overall 50', async () => {
    await query("delete from users where status = 'pending'");
    const owner = await mkUser();
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('Cap', $1) returning id", [owner.id]);
    const { token } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner.id, maxUses: 25 });
    for (let i = 0; i < 10; i++) {
      __resetRateLimitsForTests();
      expect(await (await signupPOST(rq({ email: fresh(), displayName: 'K', password: PW, inviteToken: token }))).json()).toEqual({ status: 'pending' });
    }
    const over = await signupPOST(rq({ email: fresh(), displayName: 'K', password: PW, inviteToken: token }));
    expect(over.status).toBe(409);
    const overBody = await over.json();
    const [inv] = await query<{ uses: number }>('select uses from invites where group_id = $1', [g!.id]);
    expect(inv!.uses).toBe(10); // the refused signup consumed nothing

    // 10 group pendings + 40 others = 50 → an approval-mode signup is refused with the same 409.
    await setMode('approval');
    await query(
      `insert into users (email, display_name, password_hash, status) select 'q' || g || '.' || $1 || '@x.test', 'P', 'x', 'pending' from generate_series(1, 40) g`,
      [Date.now()],
    );
    const res = await signupPOST(rq({ email: fresh(), displayName: 'N', password: PW }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(overBody); // same answer for both caps
    await setMode('invite_only');
  });
});

describe('/api/me', () => {
  it('GET / PATCH (tz validated) / sessions list + revoke', async () => {
    const u = await mkUser();
    const c = await signIn(u.email);
    const me = await (await meGET(get(c))).json();
    expect(me).toMatchObject({ id: u.id, email: u.email, displayName: 'Pat', tz: 'UTC', totpEnabled: false });
    expect((await mePATCH(rq({ tz: 'Mars/Olympus' }, c, 'PATCH'))).status).toBe(400);
    expect((await mePATCH(rq({ role: 'admin' }, c, 'PATCH'))).status).toBe(400);
    expect(await (await mePATCH(rq({ tz: 'America/Chicago', displayName: 'Pat B' }, c, 'PATCH'))).json()).toMatchObject({ tz: 'America/Chicago', displayName: 'Pat B' });
    const c2 = await signIn(u.email);
    const list = (await (await sessionsGET(get(c))).json()) as { id: string; current: boolean }[];
    expect(list).toHaveLength(2);
    const other = list.find((s) => !s.current)!;
    expect((await sessionDELETE(rq(undefined, c, 'DELETE'), { params: Promise.resolve({ id: 'not-a-uuid' }) })).status).toBe(404);
    expect((await sessionDELETE(rq(undefined, c, 'DELETE'), { params: Promise.resolve({ id: other.id }) })).status).toBe(204);
    expect((await meGET(get(c2))).status).toBe(401);
    const out = await logoutPOST(rq(undefined, c));
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    expect(out.headers.get('clear-site-data')).toBe('"cache", "storage"');
    expect((await meGET(get(c))).status).toBe(401);
  });

  it('password change re-proves the password, revokes all sessions and rotates the current one', async () => {
    const u = await mkUser();
    const c = await signIn(u.email);
    const other = await signIn(u.email);
    expect((await passwordPOST(rq({ currentPassword: 'wrong-password-123', newPassword: 'new-violet-tram-77' }, c))).status).toBe(403);
    const res = await passwordPOST(rq({ currentPassword: PW, newPassword: 'new-violet-tram-77' }, c));
    expect(res.status).toBe(200);
    expect((await meGET(get(c))).status).toBe(401);
    expect((await meGET(get(other))).status).toBe(401);
    expect((await meGET(get(cookieOf(res)))).status).toBe(200);
    expect((await loginPOST(rq({ email: u.email, password: 'new-violet-tram-77' }))).status).toBe(200);
  });

  it('reset link is single-use and revokes sessions', async () => {
    const u = await mkUser();
    const c = await signIn(u.email);
    const token = (await issueResetToken(u.id))!;
    expect((await passwordPOST(rq({ token: token.slice(0, -2) + 'AA', newPassword: 'reset-violet-tram-9' }))).status).toBe(400);
    expect((await passwordPOST(rq({ token, newPassword: 'reset-violet-tram-9' }))).status).toBe(200);
    expect((await passwordPOST(rq({ token, newPassword: 'again-violet-tram-9' }))).status).toBe(400);
    expect((await meGET(get(c))).status).toBe(401);
    expect((await loginPOST(rq({ email: u.email, password: 'reset-violet-tram-9' }))).status).toBe(200);
    // Signed-out change shape is refused.
    expect((await passwordPOST(rq({ currentPassword: PW, newPassword: 'x-violet-tram-99' }))).status).toBe(401);
  });

  it('DELETE anonymizes (step-up), kills sessions, and the email cannot sign up again', async () => {
    const admin = await mkUser({ role: 'admin' });
    const u = await mkUser();
    const c = await signIn(u.email);
    expect(await code(await meDELETE(rq(undefined, c, 'DELETE')))).toBe('step_up_required');
    const up = cookieOf(await stepUpPOST(rq({ password: PW }, c)));
    const res = await meDELETE(rq(undefined, up, 'DELETE'));
    expect(res.status).toBe(204);
    const [row] = await query<Record<string, unknown>>(
      'select status, email, display_name, password_hash, totp_secret_enc, recovery_codes_hash from users where id = $1',
      [u.id],
    );
    expect(row).toEqual({ status: 'deleted', email: `deleted+${u.id}@invalid`, display_name: 'Former member', password_hash: null, totp_secret_enc: null, recovery_codes_hash: null });
    expect((await query('select 1 from sessions where user_id = $1', [u.id])).length).toBe(0);
    expect((await loginPOST(rq({ email: u.email, password: PW }))).status).toBe(401);
    const { token } = await mintInvite({ kind: 'account', groupId: null, createdBy: admin.id, passwordHash: await hashPassword(INVITE_PW) });
    // Same answer as a fresh pending signup (no enumeration), the use is spent, and no account appears.
    const back = await signupPOST(rq({ email: u.email.toUpperCase(), displayName: 'Back', password: PW, inviteToken: token, invitePassword: INVITE_PW }));
    expect(await back.json()).toEqual({ status: 'pending' });
    expect(await query('select 1 from users where email = $1', [u.email])).toHaveLength(0);
    const [audited] = await query<{ meta: Record<string, unknown> }>("select meta from audit_log where action = 'user.delete' and target = $1", [u.id]);
    expect(JSON.stringify(audited)).not.toContain(u.email);
  });
});

describe('review fixes (round 1) + P11-1', () => {
  // Slow enough hashes that a concurrent change lands mid-verify.
  const slow = async <T>(fn: () => Promise<T>) => {
    __setScryptCostForTests(15);
    try {
      return await fn();
    } finally {
      __setScryptCostForTests(10);
    }
  };

  it('#1: a login verified against the old password loses to a reset that commits meanwhile', async () => {
    const u = await mkUser();
    await query('update users set password_hash = $2 where id = $1', [u.id, await slow(() => hashPassword(PW))]);
    const other = await hashPassword('other-violet-tram-5');
    const res = await slow(async () => {
      const p = loginPOST(rq({ email: u.email, password: PW }));
      await new Promise((r) => setTimeout(r, 15));
      await query('update users set password_hash = $2, password_changed_at = clock_timestamp() where id = $1', [u.id, other]);
      return p;
    });
    expect(res.status).toBe(401);
    expect(await query('select 1 from sessions where user_id = $1', [u.id])).toHaveLength(0);
  });

  it('#2: a login in flight while TOTP gets enabled does not skip the second factor', async () => {
    const u = await mkUser();
    await query('update users set password_hash = $2 where id = $1', [u.id, await slow(() => hashPassword(PW))]);
    const res = await slow(async () => {
      const p = loginPOST(rq({ email: u.email, password: PW }));
      await new Promise((r) => setTimeout(r, 15));
      await query("update users set totp_secret_enc = decode('00', 'hex'), totp_enabled = true where id = $1", [u.id]);
      return p;
    });
    expect(res.status).toBe(401);
    expect(await query('select 1 from sessions where user_id = $1', [u.id])).toHaveLength(0);
  });

  it('N7: a TOTP secret swapped during the hash (re-enroll) fails the re-check', async () => {
    const u = await mkUser();
    const [row] = await query<{ password_hash: string }>('select password_hash from users where id = $1', [u.id]);
    const seen = { id: u.id, password_hash: row!.password_hash, totp_enabled: true, totp_secret_enc: Buffer.from('aa', 'hex') };
    await query("update users set totp_enabled = true, totp_secret_enc = decode('aa', 'hex') where id = $1", [u.id]);
    await expect(tx((c) => assertUserUnchanged(seen, c, () => new Error('changed') as never))).resolves.toBeUndefined();
    await query("update users set totp_secret_enc = decode('bb', 'hex') where id = $1", [u.id]);
    await expect(tx((c) => assertUserUnchanged(seen, c, () => new Error('changed') as never))).rejects.toThrow('changed');
    await query('update users set totp_secret_enc = null where id = $1', [u.id]);
    await expect(tx((c) => assertUserUnchanged(seen, c, () => new Error('changed') as never))).rejects.toThrow('changed');
  });

  it('#4: invite signups answer identically for taken, deleted and free emails, and spend the use each time', async () => {
    await query("delete from users where status = 'pending'");
    const owner = await mkUser();
    const [g] = await query<{ id: string }>("insert into groups (name, created_by) values ('Enum', $1) returning id", [owner.id]);
    const { token } = await mintInvite({ kind: 'group', groupId: g!.id, createdBy: owner.id, maxUses: 3 });
    const taken = await signupPOST(rq({ email: owner.email, displayName: 'x', password: PW, inviteToken: token }));
    const free = await signupPOST(rq({ email: fresh(), displayName: 'x', password: PW, inviteToken: token }));
    expect([taken.status, await taken.text()]).toEqual([free.status, await free.text()]);
    const [inv] = await query<{ uses: number }>('select uses from invites where group_id = $1', [g!.id]);
    expect(inv!.uses).toBe(2);
  });

  it('#6: the last active admin cannot delete their account', async () => {
    await query("update users set owner = false, role = 'member' where role = 'admin'");
    const a = await mkUser({ role: 'admin' });
    await query('update users set totp_enabled = true where id = $1', [a.id]);
    const s = await createSession(a.id);
    await query('update sessions set step_up_at = now() where token_hash = $1', [s.tokenHash]);
    const res = await meDELETE(rq(undefined, `__Host-pk_session=${s.token}`, 'DELETE'));
    expect(res.status).toBe(409);
    expect((await query<{ status: string }>('select status from users where id = $1', [a.id]))[0]!.status).toBe('active');
  });

  it('#7: a malformed reset token is the generic 400, not a 500', async () => {
    for (const token of [`${'z'.repeat(36)}.9999999999.${'A'.repeat(43)}`, `${'-'.repeat(36)}.9999999999.${'A'.repeat(43)}`, 'x']) {
      expect((await passwordPOST(rq({ token, newPassword: 'reset-violet-tram-9' }))).status).toBe(400);
    }
  });

  it('#8: logout without a live session still clears the cookie', async () => {
    const res = await logoutPOST(rq(undefined, '__Host-pk_session=dead'));
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    expect(res.headers.get('clear-site-data')).toBe('"cache", "storage"');
  });

  it('P11-1: a prefix the owner logged in from skips the account-wide window; unseen prefixes still wait', async () => {
    const u = await mkUser();
    ip = '2001:db8:aa::1';
    expect((await loginPOST(rq({ email: u.email, password: PW }))).status).toBe(200);
    for (let i = 0; i < 6; i++) {
      ip = `2001:db8:c${i}::1`;
      await loginPOST(rq({ email: u.email, password: 'wrong-password-123' }));
      await query("update login_throttle set updated_at = now() - interval '1 minute' where key = $1", [`a:${u.id}`]);
    }
    await query("update login_throttle set updated_at = now() where key = $1", [`a:${u.id}`]);
    ip = '2001:db8:aa::2';
    expect((await loginPOST(rq({ email: u.email, password: PW }))).status).toBe(200);
    // The success cleared only aa's counters; account-wide is still hot for strangers.
    await query("insert into login_throttle (key, fails, updated_at) values ($1, 6, now()) on conflict (key) do update set fails = 6, updated_at = now()", [`a:${u.id}`]);
    ip = '2001:db8:bb::1';
    expect(await code(await loginPOST(rq({ email: u.email, password: 'wrong-password-123' })))).toBe('rate_limited');
    const [kp] = await query<{ n: number }>('select count(*)::int as n from known_prefixes where user_id = $1', [u.id]);
    expect(kp!.n).toBe(1);
  });
});

describe('audit + sweep', () => {
  it('a rolled-back change leaves no audit row', async () => {
    await expect(
      tx(async (c) => {
        await audit({ action: 'auth.rollback_probe', actorId: null }, c);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await query("select 1 from audit_log where action = 'auth.rollback_probe'")).toHaveLength(0);
  });

  it('platform.sweep drops idle throttle rows, dead sessions and stale pending signups', async () => {
    await query("insert into login_throttle (key, fails, updated_at) values ('a:sweep', 3, now() - interval '25 hours')");
    const p = await mkUser({ status: 'pending' });
    await query("update users set created_at = now() - interval '8 days' where id = $1", [p.id]);
    await query("insert into known_prefixes (user_id, ip_prefix, last_ok_at) values ($1, '192.0.2.9/32', now() - interval '91 days')", [(await mkUser()).id]);
    const r = await sweepPlatform();
    expect(r.prefixes).toBeGreaterThanOrEqual(1);
    expect(r.throttle).toBeGreaterThanOrEqual(1);
    expect(r.pending).toBeGreaterThanOrEqual(1);
    expect(await query('select 1 from users where id = $1', [p.id])).toHaveLength(0);
  });
});
