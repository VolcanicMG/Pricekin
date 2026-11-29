import { clearSessionCookie, destroySession, hashToken, sessionToken, withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';

export const POST = route({ auth: 'user', rate: 'write', allowTotpPending: true }, async (req) => {
  await destroySession(hashToken(sessionToken(req)!));
  return withCookie(null, clearSessionCookie());
});
