import { revokeAccountInvite } from '@/lib/admin/invites';
import { route } from '@/lib/http/route';

export const DELETE = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  await revokeAccountInvite(ctx.session.userId, ctx.ipPrefix, ctx.params.id ?? '');
});
