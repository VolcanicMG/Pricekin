import { deleteAccount, getMe, updateMe } from '@/lib/auth/account';
import { displayName } from '@/lib/auth/fields';
import { clearSessionCookie, withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';
import { body, obj, opt, str } from '@/lib/http/validate';

const Patch = obj({ displayName: opt(displayName), tz: opt(str({ min: 1, max: 64 })) });

export const GET = route({ auth: 'user', rate: 'read', allowTotpPending: true }, async (_req, ctx) => getMe(ctx.session));

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, ctx) => {
  await updateMe(ctx.session.userId, await body(req, Patch));
  return getMe(ctx.session);
});

export const DELETE = route({ auth: 'user', rate: 'write', stepUp: true }, async (_req, ctx) => {
  await deleteAccount(ctx.session.userId, ctx.ipPrefix);
  return withCookie(null, clearSessionCookie());
});
