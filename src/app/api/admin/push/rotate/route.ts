import { enablePush } from '@/lib/admin/push';
import { route } from '@/lib/http/route';

/** Rotating the VAPID pair signs every device out of push, so it keeps H4d step-up (v0.18; on/off don't). */
export const POST = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => enablePush(ctx.session.userId, ctx.ipPrefix, true, true));
