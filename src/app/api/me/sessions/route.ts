import { hashToken, listSessions, sessionToken } from '@/lib/auth/session';
import { route } from '@/lib/http/route';

export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  const t = sessionToken(req);
  return listSessions(ctx.session.userId, t ? hashToken(t) : null);
});
