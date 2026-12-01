import { productIdOr404 as uuidOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { dismissSuggestion } from '@/lib/savedSearch/suggestions';

/** Dismisses one of the caller's suggestions (404 unless owned and open). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  await dismissSuggestion(ctx.session.userId, uuidOr404(ctx.params.sid));
});
