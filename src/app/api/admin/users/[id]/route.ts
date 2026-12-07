import { deleteUser, getUser, updateUser } from '@/lib/admin/users';
import { notFoundUnless } from '@/lib/http/notFound';
import { route, stepUpFresh } from '@/lib/http/route';
import { body, obj, oneOf, opt } from '@/lib/http/validate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const Patch = obj({ status: opt(oneOf(['active', 'suspended'] as const)), role: opt(oneOf(['admin', 'member'] as const)) });

export const GET = route({ auth: 'admin', rate: 'read' }, async (_req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  return getUser(ctx.params.id!);
});

// Step-up is checked in updateUser: approving a pending sign-up skips it (v0.17), every other change needs it.
export const PATCH = route({ auth: 'admin', rate: 'write' }, async (req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  return updateUser(ctx.session.userId, ctx.params.id!, await body(req, Patch), ctx.ipPrefix, stepUpFresh(ctx.session));
});

/** v0.29: delete a suspended account and its data (step-up, audited `user.admin_delete`). */
export const DELETE = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  await deleteUser(ctx.session.userId, ctx.params.id!, ctx.ipPrefix);
});
