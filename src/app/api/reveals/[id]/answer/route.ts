import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { idParam } from '@/lib/wishlist/common';
import { answerBody, answerReveal } from '@/lib/wishlist/reveals';

export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return answerReveal(session.userId, id, (await body(req, answerBody)).answer);
});
