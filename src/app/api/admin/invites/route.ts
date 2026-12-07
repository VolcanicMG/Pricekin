import { listAccountInvites, mintAccountInvite } from '@/lib/admin/invites';
import { email } from '@/lib/auth/fields';
import { route } from '@/lib/http/route';
import { body, int, obj, opt, str } from '@/lib/http/validate';

// v0.27: the invite password is required (8..128); people enter it on the signup form.
const Mint = obj({ email: opt(email), maxUses: opt(int({ min: 1, max: 25 })), ttlDays: opt(int({ min: 1, max: 14 })), password: str({ min: 8, max: 128 }) });

export const GET = route({ auth: 'admin', rate: 'read' }, async () => listAccountInvites());

// v0.27: no step-up for minting (still admin-only, CSRF, expensive tier).
export const POST = route({ auth: 'admin', rate: 'expensive' }, async (req, ctx) =>
  mintAccountInvite(ctx.session.userId, ctx.ipPrefix, await body(req, Mint)),
);
