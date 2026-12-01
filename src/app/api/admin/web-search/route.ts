import { setWebSearch, webSearchStatus } from '@/lib/admin/searchFallback';
import { route } from '@/lib/http/route';
import { body, bool, obj } from '@/lib/http/validate';

// v0.21 web product search toggle. Status reads no secret; turning it on or off sends (or stops sending) people's
// queries to search engines, so it needs step-up like the search-fallback source (H4d). The target is SEARXNG_URL only.
export const GET = route({ auth: 'admin', rate: 'read' }, async () => webSearchStatus());

export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) =>
  setWebSearch(ctx.session.userId, ctx.ipPrefix, (await body(req, obj({ enabled: bool() }))).enabled));
