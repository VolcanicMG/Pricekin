import { factorCode, passwordIn } from '@/lib/auth/fields';
import { withCookie } from '@/lib/auth/session';
import { stepUp } from '@/lib/auth/stepup';
import { route } from '@/lib/http/route';
import { body, obj, opt } from '@/lib/http/validate';

const Body = obj({ password: passwordIn, totp: opt(factorCode) });

// allowTotpPending: a policy-pending user must step up (password) before enrolling (v0.13).
export const POST = route({ auth: 'user', rate: 'auth', allowTotpPending: true }, async (req, ctx) => {
  const b = await body(req, Body);
  return withCookie(null, await stepUp(req, ctx.session.userId, ctx.ipPrefix, { password: b.password, code: b.totp }));
});
