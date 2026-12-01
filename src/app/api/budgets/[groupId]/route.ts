import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { putBudget, putBudgetBody } from '@/lib/wishlist/budgets';
import { idParam } from '@/lib/wishlist/common';

/** Sets the caller's budget for one of their groups (both null clears it); 404 if they aren't in it. */
export const PUT = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.groupId);
  return putBudget(session.userId, id, await body(req, putBudgetBody));
});
