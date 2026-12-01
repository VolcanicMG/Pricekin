import { productIdOr404 as uuidOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { trackSuggestion } from '@/lib/savedSearch/suggestions';

/** Tracks one of the caller's suggestions through `trackUrl` (404 unless owned and open). */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, ctx) => trackSuggestion(ctx.session.userId, uuidOr404(ctx.params.sid)));
