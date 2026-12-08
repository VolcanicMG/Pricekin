import type { AdminUserRow, AiAdminView, AiStoreSearchConfig, AuditRow, InviteRow, Me, MySession, SetupStatus } from '@/lib/types';
import { ApiFailure } from '../api';
import { LONG, type FixtureRoute } from './types';

const day = (n: number) => new Date(Date.now() + n * 86400e3).toISOString();
const admin = { id: 'u1', displayName: 'Ada Admin' };

const me: Me = { id: 'u1', email: LONG.email, displayName: LONG.name, role: 'admin', tz: 'America/New_York', totpEnabled: true, totpPending: false, totpRequired: false, stepUpAt: null, createdAt: day(-90), birthday: '02-29', birthdayShared: true };

let ai: AiAdminView = { enabled: false, model: 'claude-opus-5-5', country: 'US', perUserDay: 10, perInstanceDay: 50, keySet: false, usedToday: 3 };

const sessions: MySession[] = [
  { id: 's1', current: true, createdAt: day(-2), lastSeenAt: day(0), expiresAt: day(28), ipPrefix: '203.0.113.0/32', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { id: 's2', current: false, createdAt: day(-10), lastSeenAt: day(-3), expiresAt: day(20), ipPrefix: '2001:db8:85a3::/64', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' },
  { id: 's3', current: false, createdAt: day(-20), lastSeenAt: day(-19), expiresAt: day(10), ipPrefix: null, ua: null },
];

const users: AdminUserRow[] = [
  { id: 'u1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin', status: 'active', totpEnabled: true, createdAt: day(-90), lastSeenAt: day(0), viaInvite: null, owner: true },
  { id: 'u2', email: LONG.email, displayName: LONG.name, role: 'member', status: 'pending', totpEnabled: false, createdAt: day(-1), lastSeenAt: null, viaInvite: { kind: 'group', groupName: LONG.group, createdBy: { id: 'u3', displayName: LONG.name } }, owner: false },
  { id: 'u3', email: 'bo@example.com', displayName: 'Bo Member', role: 'member', status: 'active', totpEnabled: false, createdAt: day(-40), lastSeenAt: day(-2), viaInvite: null, owner: false },
  { id: 'u4', email: 'cy@example.com', displayName: 'Cy Suspended', role: 'member', status: 'suspended', totpEnabled: true, createdAt: day(-60), lastSeenAt: day(-30), viaInvite: null, owner: false },
  { id: 'u5', email: 'deleted+u5@invalid', displayName: 'Former member', role: 'member', status: 'deleted', totpEnabled: false, createdAt: day(-80), lastSeenAt: day(-70), viaInvite: null, owner: false },
];

const invites: InviteRow[] = [
  { id: 'a1b2', kind: 'account', groupId: null, groupName: null, email: LONG.email, createdBy: admin, maxUses: 1, uses: 0, expiresAt: day(6), createdAt: day(-1), revokedAt: null },
  { id: 'c3d4', kind: 'group', groupId: 'g1', groupName: LONG.group, email: null, createdBy: { id: 'u3', displayName: LONG.name }, maxUses: 25, uses: 3, expiresAt: day(10), createdAt: day(-4), revokedAt: null },
  { id: 'e5f6', kind: 'account', groupId: null, groupName: null, email: null, createdBy: admin, maxUses: 5, uses: 1, expiresAt: day(3), createdAt: day(-8), revokedAt: day(-2) },
  { id: 'a7b8', kind: 'account', groupId: null, groupName: null, email: 'old@example.com', createdBy: admin, maxUses: 1, uses: 0, expiresAt: day(-1), createdAt: day(-15), revokedAt: null },
];

let trustedRetailers: string[] = ['crutchfield.com', 'shop.example-outdoor-gear-cooperative.co.uk'];
let registrationMode: 'invite_only' | 'approval' = 'invite_only';
let totpPolicy: 'off' | 'admins' | 'everyone' = 'off';

const audit = (from: number): AuditRow[] =>
  Array.from({ length: 20 }, (_, i) => {
    const n = from - i;
    return {
      id: String(n),
      at: new Date(Date.now() - (200 - n) * 3600e3).toISOString(),
      actor: n % 5 === 0 ? null : n % 3 === 0 ? { id: 'u2', displayName: LONG.name } : admin,
      ipPrefix: n % 2 ? '203.0.113.0/32' : '2001:db8:85a3:8d3:1319:8a2e::/64',
      action: ['auth.login', 'admin.user.approve', 'secret.set', 'invite.mint', 'auth.lockout'][n % 5]!,
      target: n % 4 === 0 ? null : n % 3 === 0 ? LONG.email : 'u3',
      meta: n % 3 === 0 ? { name: 'vapid_private_key', reason: LONG.occasion, attempts: 5, nested: { a: 1 } } : { ok: true },
    };
  }).filter((r) => Number(r.id) > 0);

const codes = Array.from({ length: 10 }, (_, i) => `${(0x1a2b3 + i * 7919).toString(36)}-${(0x9f8e7 + i * 104729).toString(36)}`.toUpperCase());
const ok = {};

let vapidPublicKey: string | null = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
let pushOn = true;

export const routes: FixtureRoute[] = [
  { method: 'GET', path: /^\/api\/admin\/ai$/, handle: (): AiAdminView => ai },
  { method: 'PUT', path: /^\/api\/admin\/ai$/, handle: ({ body }) => (ai = { ...ai, ...(body as AiStoreSearchConfig) }) },
  { method: 'PUT', path: /^\/api\/admin\/ai\/key$/, handle: () => void (ai = { ...ai, keySet: true }) },
  { method: 'DELETE', path: /^\/api\/admin\/ai\/key$/, handle: () => void (ai = { ...ai, keySet: false }) },
  { method: 'POST', path: /^\/api\/admin\/ai\/test$/, handle: () => (ai.keySet ? { ok: true } : { ok: false, error: 'not_configured' }) },
  { method: 'GET', path: /^\/api\/admin\/push$/, handle: () => ({ enabled: pushOn, vapidPublicKey }) },
  { method: 'POST', path: /^\/api\/admin\/push$/, handle: () => ({ enabled: (pushOn = true), vapidPublicKey: (vapidPublicKey ??= `BK${Date.now()}`) }) },
  { method: 'POST', path: /^\/api\/admin\/push\/rotate$/, handle: () => ({ enabled: (pushOn = true), vapidPublicKey: (vapidPublicKey = `BK${Date.now()}`) }) },
  { method: 'DELETE', path: /^\/api\/admin\/push$/, handle: () => void (pushOn = false) },
  { method: 'GET', path: /^\/api\/setup\/status$/, handle: (): SetupStatus => ({ needsSetup: true }) },
  { method: 'POST', path: /^\/api\/setup$/, handle: () => ok },
  { method: 'POST', path: /^\/api\/auth\/login$/, handle: ({ body }) => {
    const b = body as { password?: string; code?: string };
    if (b.password === 'locked') throw new ApiFailure('locked', 'Locked', 423);
    if (b.password === 'pending') throw new ApiFailure('pending_approval', 'Pending', 403);
    if (!b.code) throw new ApiFailure('totp_code_required' as never, 'Code required', 401);
    return ok;
  } },
  { method: 'POST', path: /^\/api\/auth\/recovery$/, handle: () => ok },
  { method: 'POST', path: /^\/api\/auth\/signup$/, handle: ({ body }) => ({ status: (body as { inviteToken?: string }).inviteToken === 'acct' ? 'active' : 'pending' }) },
  { method: 'POST', path: /^\/api\/invites\/redeem$/, handle: ({ body }) => {
    const t = (body as { token: string }).token;
    if (t === 'group') return { kind: 'group', groupName: LONG.group, needsAccount: true };
    if (t === 'joined') return { kind: 'group', groupName: LONG.group, needsAccount: false };
    if (t === 'acct') return { kind: 'account', needsAccount: true };
    throw new ApiFailure('invalid_invite', 'Invalid invite', 400);
  } },
  { method: 'POST', path: /^\/api\/auth\/password$/, handle: () => ok },
  { method: 'POST', path: /^\/api\/auth\/totp$/, handle: ({ body }) =>
    (body as { code?: string } | undefined)?.code
      ? { recoveryCodes: codes }
      : { otpauthUri: `otpauth://totp/Pricekin:${encodeURIComponent(LONG.email)}?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Pricekin&algorithm=SHA1&digits=6&period=30`, secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' } },
  { method: 'DELETE', path: /^\/api\/auth\/totp$/, handle: () => undefined },
  { method: 'POST', path: /^\/api\/auth\/recovery-codes$/, handle: () => ({ recoveryCodes: codes }) },
  { method: 'GET', path: /^\/api\/me$/, handle: () => me },
  { method: 'PATCH', path: /^\/api\/me$/, handle: ({ body }) => Object.assign(me, body) },
  { method: 'DELETE', path: /^\/api\/me$/, handle: () => undefined },
  { method: 'GET', path: /^\/api\/me\/sessions$/, handle: () => sessions },
  { method: 'DELETE', path: /^\/api\/me\/sessions\/(?<id>[^/]+)$/, handle: () => undefined },
  { method: 'GET', path: /^\/api\/admin\/users$/, handle: () => users },
  { method: 'PATCH', path: /^\/api\/admin\/users\/(?<id>[^/]+)$/, handle: ({ params, body }) => Object.assign(users.find((u) => u.id === params.id) ?? {}, body) },
  { method: 'POST', path: /^\/api\/admin\/users\/(?<id>[^/]+)\/reset-link$/, handle: () => ({ url: `https://pricekin.example.com/reset#${'k'.repeat(43)}` }) },
  { method: 'GET', path: /^\/api\/admin\/invites$/, handle: () => invites },
  { method: 'POST', path: /^\/api\/admin\/invites$/, handle: () => ({ invite: invites[0], url: `https://pricekin.example.com/invite#${'t'.repeat(43)}` }) },
  { method: 'DELETE', path: /^\/api\/admin\/invites\/(?<id>[^/]+)$/, handle: () => undefined },
  { method: 'GET', path: /^\/api\/admin\/settings$/, handle: () => ({ registrationMode, trustedRetailers, totpPolicy }) },
  {
    method: 'PATCH',
    path: /^\/api\/admin\/settings$/,
    handle: ({ body }) => {
      const b = body as { registrationMode?: typeof registrationMode; trustedRetailers?: string[]; totpPolicy?: typeof totpPolicy };
      registrationMode = b.registrationMode ?? registrationMode;
      trustedRetailers = b.trustedRetailers ?? trustedRetailers;
      totpPolicy = b.totpPolicy ?? totpPolicy;
      return { registrationMode, trustedRetailers, totpPolicy };
    },
  },
  { method: 'GET', path: /^\/api\/admin\/audit$/, handle: ({ query }) => {
    const rows = audit(query.get('before') ? Number(query.get('before')) - 1 : 45);
    const last = rows.at(-1);
    return { rows, nextCursor: last && Number(last.id) > 1 ? last.id : null };
  } },
];
