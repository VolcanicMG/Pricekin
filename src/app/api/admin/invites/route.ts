import { listAccountInvites, mintAccountInvite } from '@/lib/admin/invites';
import { email } from '@/lib/auth/fields';
import { route } from '@/lib/http/route';
import { body, int, obj, opt } from '@/lib/http/validate';

const Mint = obj({ email: opt(email), maxUses: opt(int({ min: 1, max: 25 })), ttlDays: opt(int({ min: 1, max: 14 })) });

export const GET = route({ auth: 'admin', rate: 'read' }, async () => listAccountInvites());

export const POST = route({ auth: 'admin', rate: 'expensive', stepUp: true }, async (req, ctx) =>
  mintAccountInvite(ctx.session.userId, ctx.ipPrefix, await body(req, Mint)),
);
