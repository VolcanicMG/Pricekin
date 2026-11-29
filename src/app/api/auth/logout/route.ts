import { clearSessionCookie, destroySession, hashToken, sessionToken, withCookie } from '@/lib/auth/session';
import { route } from '@/lib/http/route';

// auth 'none' so a dead or expired session still gets its cookie cleared (CSRF still applies: POST).
export const POST = route({ auth: 'none', rate: 'write' }, async (req) => {
  const token = sessionToken(req);
  if (token) await destroySession(hashToken(token));
  const res = withCookie(null, clearSessionCookie());
  // P8-6: wipe cached pages/storage too; the cookie itself is cleared explicitly above.
  res.headers.set('Clear-Site-Data', '"cache", "storage"');
  return res;
});
