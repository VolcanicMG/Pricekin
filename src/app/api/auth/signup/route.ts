import { displayName, email, newPassword } from '@/lib/auth/fields';
import { withCookie } from '@/lib/auth/session';
import { signup } from '@/lib/auth/signup';
import { route } from '@/lib/http/route';
import { body, obj, opt, str } from '@/lib/http/validate';

const Body = obj({ email, displayName, password: newPassword, inviteToken: opt(str({ min: 16, max: 128 })), invitePassword: opt(str({ min: 1, max: 128 })) });

export const POST = route({ auth: 'none', rate: 'auth' }, async (req, ctx) => {
  const r = await signup(req, await body(req, Body), { ipPrefix: ctx.ipPrefix });
  return r.cookie ? withCookie({ status: r.status }, r.cookie) : { status: r.status };
});
