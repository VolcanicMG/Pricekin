import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { findStoreLinks, findStoreLinksWithAi } from '@/lib/wishlist/storeLinks';

/** v0.18 "Find a store link": catalog matches for the owner's item title (A7 as the caller). Owner only; else 404. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session, params }) => findStoreLinks(session.userId, idParam(params.id)));

/** The same plus the AI agent: POST (H5) on the expensive tier, like `POST /api/search`. Writes nothing. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, { session, params }) => findStoreLinksWithAi(session.userId, idParam(params.id)));
