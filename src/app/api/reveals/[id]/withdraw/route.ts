import { route } from '@/lib/http/route';
import { idParam } from '@/lib/wishlist/common';
import { withdrawReveal } from '@/lib/wishlist/reveals';

export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, { session, params }) => withdrawReveal(session.userId, idParam(params.id)));
