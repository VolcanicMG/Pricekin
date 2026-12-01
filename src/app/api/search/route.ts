import { AGENT_FALLBACK_NOTE, AgentFailed, runAgent } from '@/lib/ai/agent';
import type { AgentSearchResult } from '@/lib/ai/cards';
import { route } from '@/lib/http/route';
import { take } from '@/lib/http/rateLimit';
import { bool, obj, opt, str } from '@/lib/http/validate';
import { parseQuery } from '@/lib/search/parse';
import { search } from '@/lib/search/search';

const params = obj({ q: str({ min: 1, max: 200 }), ai: opt(bool()) });

/**
 * Rule-parser search; with `ai` the v0.17 agent runs instead (expensive tier + daily AI caps). Any agent failure or
 * budget breach falls back to the rule parser with a note.
 */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx): Promise<AgentSearchResult> => {
  const { q, ai } = params(Object.fromEntries(new URL(req.url).searchParams));
  const userId = ctx.session.userId;
  if (!ai) return { ...(await search({ q }, userId)), cards: null, aiNote: null };
  take('expensive', userId);
  try {
    return { parsed: parseQuery(q), usedAi: true, results: [], cards: await runAgent(q, userId), aiNote: null };
  } catch (err) {
    console.warn(`ai: agent fell back (${err instanceof AgentFailed ? err.reason : 'error'})`);
    return { ...(await search({ q }, userId)), cards: null, aiNote: AGENT_FALLBACK_NOTE };
  }
});
