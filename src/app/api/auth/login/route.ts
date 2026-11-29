import { email, factorCode, passwordIn } from '@/lib/auth/fields';
import { login } from '@/lib/auth/login';
import { withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';
import { body, obj, opt } from '@/lib/http/validate';

const Body = obj({ email, password: passwordIn, code: opt(factorCode) });

export const POST = route({ auth: 'none', rate: 'auth' }, async (req, ctx) =>
  withCookie({ ok: true }, await login(req, await body(req, Body), { ipPrefix: ctx.ipPrefix })),
);
