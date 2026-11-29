import { beginTotp, disableTotp, finishTotp } from '@/lib/auth/account';
import { withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';

const STEP_UP_MS = 5 * 60 * 1000;
const Confirm = obj({ code: str({ min: 6, max: 6 }) });

// No body → start enrollment; {code} → confirm.
export const POST = route({ auth: 'user', rate: 'auth', allowTotpPending: true }, async (req, ctx) => {
  const text = await req.clone().text();
  if (!text.trim()) {
    const fresh = !!ctx.session.stepUpAt && Date.now() - ctx.session.stepUpAt.getTime() < STEP_UP_MS;
    return beginTotp(ctx.session, fresh);
  }
  const { code } = await body(req, Confirm);
  const r = await finishTotp(ctx.session.userId, code, { ipPrefix: ctx.ipPrefix, ua: req.headers.get('user-agent') });
  return withCookie({ recoveryCodes: r.recoveryCodes }, r.cookie);
});

export const DELETE = route({ auth: 'user', rate: 'write', stepUp: true }, async (req, ctx) =>
  withCookie(null, await disableTotp(ctx.session, { ipPrefix: ctx.ipPrefix, ua: req.headers.get('user-agent') })),
);
