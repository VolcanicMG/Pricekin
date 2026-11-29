import { getUser, updateUser } from '@/lib/admin/users';
import { notFoundUnless } from '@/lib/http/notFound';
import { route } from '@/lib/http/route';
import { body, obj, oneOf, opt } from '@/lib/http/validate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const Patch = obj({ status: opt(oneOf(['active', 'suspended'] as const)), role: opt(oneOf(['admin', 'member'] as const)) });

export const GET = route({ auth: 'admin', rate: 'read' }, async (_req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  return getUser(ctx.params.id!);
});

export const PATCH = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  return updateUser(ctx.session.userId, ctx.params.id!, await body(req, Patch), ctx.ipPrefix);
});
