import { disablePush, enablePush, pushStatus } from '@/lib/admin/push';
import { route, stepUpFresh } from '@/lib/http/route';
import { body, obj } from '@/lib/http/validate';

export const GET = route({ auth: 'admin', rate: 'read' }, async () => pushStatus());

/** v0.18: turning an existing pair back on needs no step-up; generating the first pair does (C5). Rotation: `/rotate`. */
export const POST = route({ auth: 'admin', rate: 'write' }, async (req, ctx) => {
  // an old client's `{rotate: true}` is a 400 (unknown field), never a silent enable
  if ((await req.clone().text()).trim()) await body(req, obj({}));
  return enablePush(ctx.session.userId, ctx.ipPrefix, false, stepUpFresh(ctx.session));
});

/** v0.18: turning push off needs no step-up. */
export const DELETE = route({ auth: 'admin', rate: 'write' }, async (_req, ctx) => {
  await disablePush(ctx.session.userId, ctx.ipPrefix);
});
