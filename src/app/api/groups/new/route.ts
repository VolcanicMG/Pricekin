import { route } from '@/lib/http/route';
import { newGifts } from '@/lib/wishlist/items';

/** v0.32: new-gift counts for the Groups badge (total + per group). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => newGifts(session.userId));
