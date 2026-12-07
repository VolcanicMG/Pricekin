import { route } from '@/lib/http/route';
import { body, obj, oneOf } from '@/lib/http/validate';
import { idParam } from '@/lib/wishlist/common';
import { answerInvitation } from '@/lib/wishlist/invitations';

const Answer = obj({ answer: oneOf(['accept', 'decline'] as const) });

/** v0.28: the invitee accepts (joins) or declines; anyone else 404. */
export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session, params }) => {
  const id = idParam(params.id);
  return answerInvitation(session.userId, id, (await body(req, Answer)).answer === 'accept');
});
