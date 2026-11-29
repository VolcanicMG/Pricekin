import { clearSessionCookie, destroySession, hashToken, sessionToken, withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';

export const POST = route({ auth: 'user', rate: 'write', allowTotpPending: true }, async (req) => {
  await destroySession(hashToken(sessionToken(req)!));
  const res = withCookie(null, clearSessionCookie());
  // P8-6: wipe cached pages/storage too; the cookie itself is cleared explicitly above.
  res.headers.set('Clear-Site-Data', '"cache", "storage"');
  return res;
});
