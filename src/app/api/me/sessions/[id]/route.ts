import { revokeSessionById } from '@/lib/auth/session';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id) || !(await revokeSessionById(ctx.session.userId, id))) throw new HttpError('not_found');
});
