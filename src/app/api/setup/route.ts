import { displayName, email, newPassword } from '@/lib/auth/fields';
import { withCookie } from '@/lib/auth/session';
import { completeSetup } from '@/lib/auth/setup';
import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';

const Body = obj({ token: str({ min: 1, max: 128 }), email, displayName, password: newPassword });

export const POST = route({ auth: 'setup', rate: 'auth' }, async (req, ctx) => {
  const { cookie } = await completeSetup(await body(req, Body), { ipPrefix: ctx.ipPrefix, ua: req.headers.get('user-agent') });
  return withCookie({ ok: true }, cookie);
});
