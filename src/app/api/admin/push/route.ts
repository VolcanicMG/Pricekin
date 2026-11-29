import { disablePush, enablePush, pushStatus } from '@/lib/admin/push';
import { route } from '@/lib/http/route';
import { body, bool, obj, opt } from '@/lib/http/validate';

const Enable = obj({ rotate: opt(bool()) });

export const GET = route({ auth: 'admin', rate: 'read' }, async () => pushStatus());

export const POST = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  const text = await req.clone().text();
  const { rotate } = text.trim() ? await body(req, Enable) : { rotate: false };
  return enablePush(ctx.session.userId, ctx.ipPrefix, rotate ?? false);
});

export const DELETE = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  await disablePush(ctx.session.userId, ctx.ipPrefix);
});
