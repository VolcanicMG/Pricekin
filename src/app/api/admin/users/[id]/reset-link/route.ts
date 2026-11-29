import { issueResetLink } from '@/lib/admin/users';
import { notFoundUnless } from '@/lib/http/notFound';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const POST = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  notFoundUnless(UUID.test(ctx.params.id ?? ''));
  return issueResetLink(ctx.session.userId, ctx.params.id!, ctx.ipPrefix);
});
