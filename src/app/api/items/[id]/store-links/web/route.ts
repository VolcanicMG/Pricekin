import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { findStoreLinksWeb } from '@/lib/wishlist/storeLinks';

/** v0.21 "Find a store link" web results for the owner's item title (no AI). Expensive tier; owner only, else 404. Writes nothing. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session, params }) => findStoreLinksWeb(session.userId, idParam(params.id), req.signal));
