import { regenerateRecoveryCodes } from '@/lib/auth/account';
import { route } from '@/lib/http/route';

export const POST = route({ auth: 'user', rate: 'write', stepUp: true }, async (_req, ctx) => ({
  recoveryCodes: await regenerateRecoveryCodes(ctx.session.userId, ctx.ipPrefix),
}));
