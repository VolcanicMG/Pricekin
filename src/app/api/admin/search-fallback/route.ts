import { searchFallbackStatus, setSearchFallback } from '@/lib/admin/searchFallback';
import { route } from '@/lib/http/route';
import { body, int, obj, oneOf } from '@/lib/http/validate';

const Put = obj({
  source: oneOf(['searxng', 'brave', 'off'] as const),
  monthlyCap: int({ min: 0, max: 1_000_000 }),
  searxngDailyBudget: int({ min: 0, max: 10_000 }),
});

// v0.20: status needs no step-up (no secret is read); changing source or limits does (H4d). Brave's key is /api/admin/secrets/brave_key.
export const GET = route({ auth: 'admin', rate: 'read' }, async () => searchFallbackStatus());

export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => setSearchFallback(ctx.session.userId, ctx.ipPrefix, await body(req, Put)));
