import { route } from '@/lib/http/route';
import { listSuggestions } from '@/lib/savedSearch/suggestions';

/** v0.17: the caller's open AI suggestions (owner only). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => listSuggestions(ctx.session.userId));
