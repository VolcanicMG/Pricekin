import { disablePush, enablePush, pushStatus } from '@/lib/admin/push';
import { route } from '@/lib/http/route';
import { body, obj } from '@/lib/http/validate';

export const GET = route({ auth: 'admin', rate: 'read' }, async () => pushStatus());

/** v0.18: turning push on needs no step-up (idempotent; rotation is `POST /api/admin/push/rotate`, step-up). */
export const POST = route({ auth: 'admin', rate: 'write' }, async (req, ctx) => {
  // an old client's `{rotate: true}` is a 400 (unknown field), never a silent enable
  if ((await req.clone().text()).trim()) await body(req, obj({}));
  return enablePush(ctx.session.userId, ctx.ipPrefix, false);
});

/** v0.18: turning push off needs no step-up. */
export const DELETE = route({ auth: 'admin', rate: 'write' }, async (_req, ctx) => {
  await disablePush(ctx.session.userId, ctx.ipPrefix);
});
