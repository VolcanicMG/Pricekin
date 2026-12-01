import { AGENT_FALLBACK_NOTE, AgentFailed, runAgent } from '@/lib/ai/agent';
import type { AgentSearchResult } from '@/lib/ai/cards';
import { route } from '@/lib/http/route';
import { body, obj, opt, str } from '@/lib/http/validate';
import { parseQuery } from '@/lib/search/parse';
import { search } from '@/lib/search/search';

// `ai` is accepted for old clients and ignored: a GET never runs the AI agent (no side effects, H1).
const params = obj({ q: str({ min: 1, max: 200 }), ai: opt(str({ max: 5 })) });

/** Rule-parser search only. */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx): Promise<AgentSearchResult> => {
  const { q } = params(Object.fromEntries(new URL(req.url).searchParams));
  return { ...(await search({ q }, ctx.session.userId)), cards: null, aiNote: null };
});

/**
 * v0.17 AI search: POST so H5 (Origin + `x-pricekin`) stops cross-site triggering; expensive tier + daily AI caps.
 * Any agent failure or budget breach falls back to the rule parser with a note.
 */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx): Promise<AgentSearchResult> => {
  const { q } = await body(req, obj({ q: str({ min: 1, max: 200 }) }));
  const userId = ctx.session.userId;
  try {
    return { parsed: parseQuery(q), usedAi: true, results: [], cards: await runAgent(q, userId), aiNote: null };
  } catch (err) {
    console.warn(`ai: agent fell back (${err instanceof AgentFailed ? err.reason : 'error'})`);
    return { ...(await search({ q }, userId)), cards: null, aiNote: AGENT_FALLBACK_NOTE };
  }
});
