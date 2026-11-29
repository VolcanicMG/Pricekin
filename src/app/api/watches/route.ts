import { route } from '@/lib/http/route';
import { listWatches } from '@/lib/wishlist/watches';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => listWatches(session.userId));
