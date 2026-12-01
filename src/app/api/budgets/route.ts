import { route } from '@/lib/http/route';
import { myBudgets } from '@/lib/wishlist/budgets';

/** The caller's per-group gift budgets (private to them). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => myBudgets(session.userId));
