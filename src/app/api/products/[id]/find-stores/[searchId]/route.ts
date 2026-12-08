import { productIdOr404 } from '@/lib/deals/product';
import { route } from '@/lib/http/route';
import { cancelStoreSearch, readStoreSearch } from '@/lib/ingest/findStores';

// both path ids are uuids; anything else is a 404 like an unknown id
const searchId = (p: Record<string, string | undefined>) => {
  productIdOr404(p.id);
  return productIdOr404(p.searchId);
};

/** v0.31: one lookup's progress and suggestions, for its requester only (anyone else 404). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => readStoreSearch(searchId(ctx.params), ctx.session.userId));

/** v0.31: stop a running lookup (no more page reads; nothing is suggested). */
export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  await cancelStoreSearch(searchId(ctx.params), ctx.session.userId);
});
