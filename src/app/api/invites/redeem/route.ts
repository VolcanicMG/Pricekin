import { redeemInvite } from '@/lib/auth/invites';
import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';

const Body = obj({ token: str({ min: 1, max: 128 }) });

export const POST = route({ auth: 'none', rate: 'auth' }, async (req, ctx) => redeemInvite((await body(req, Body)).token, ctx.session));
