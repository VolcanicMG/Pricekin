import { changePassword, consumeResetToken } from '@/lib/auth/account';
import { factorCode, newPassword, passwordIn } from '@/lib/auth/fields';
import { withCookie } from '@/lib/auth/session';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, obj, opt, str } from '@/lib/http/validate';

const Reset = obj({ token: str({ min: 1, max: 200 }), newPassword });
const Change = obj({ currentPassword: passwordIn, newPassword, code: opt(factorCode) });

// auth 'none' so the reset-link shape works signed out; the change shape requires a full session.
export const POST = route({ auth: 'none', rate: 'auth' }, async (req, ctx) => {
  const raw: unknown = await body(req, (v) => v);
  if (raw && typeof raw === 'object' && 'token' in raw) {
    const b = Reset(raw);
    await consumeResetToken(b.token, b.newPassword, ctx.ipPrefix);
    return { ok: true };
  }
  const s = ctx.session;
  if (!s) throw new HttpError('unauthenticated');
  if (s.totpPending) throw new HttpError('totp_enroll_required');
  const cookie = await changePassword(s.userId, Change(raw), { ipPrefix: ctx.ipPrefix, ua: req.headers.get('user-agent') });
  return withCookie({ ok: true }, cookie);
});
