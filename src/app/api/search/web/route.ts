import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';
import { webSearch } from '@/lib/search/web';

/**
 * v0.21 web product search (SearXNG + our page checks). POST (H5) on the expensive tier, plus a per-user hourly cap and
 * SearXNG's shared daily budget. Only the caller's own query leaves the box. 404 when web search is off or not configured.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session }) => {
  const { q } = await body(req, obj({ q: str({ min: 1, max: 200 }) }));
  return webSearch(q, session.userId, req.signal);
});
