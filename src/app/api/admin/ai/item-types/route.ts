import { aiItemTypesEnabled, setAiItemTypes } from '@/lib/ai/itemTypes';
import { route } from '@/lib/http/route';
import { body, bool, obj } from '@/lib/http/validate';

/** Admin toggle "Use AI to guess item types" (v0.17), default off. */
export const GET = route({ auth: 'admin', rate: 'read', stepUp: true }, async () => ({ enabled: await aiItemTypesEnabled() }));

export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  const { enabled } = await body(req, obj({ enabled: bool() }));
  return setAiItemTypes(ctx.session.userId, ctx.ipPrefix, enabled);
});
