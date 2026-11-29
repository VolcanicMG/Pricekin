import { route } from '@/lib/http/route';
import { take } from '@/lib/http/rateLimit';
import { bool, obj, opt, str } from '@/lib/http/validate';
import { search } from '@/lib/search/search';

const params = obj({ q: str({ min: 1, max: 200 }), ai: opt(bool()) });

export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  const { q, ai } = params(Object.fromEntries(new URL(req.url).searchParams));
  if (ai) take('expensive', ctx.session.userId);
  return search({ q, ai }, ctx.session.userId);
});
