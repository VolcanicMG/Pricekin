import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { markRead, readBody } from '@/lib/notify/inbox';

export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) => {
  await markRead(session.userId, await body(req, readBody));
});
