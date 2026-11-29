import { route } from '@/lib/http/route';
import { body, int, obj, opt } from '@/lib/http/validate';
import { created, idParam } from '@/lib/wishlist/common';
import { assertGroupAdmin } from '@/lib/wishlist/groups';
import { mintInvite } from '@/lib/wishlist/seams';

const mintBody = obj({ maxUses: opt(int({ min: 1, max: 25 })), ttlDays: opt(int({ min: 1, max: 14 })) });

/** Group admins mint a group invite (single-use, 7 days by default). The token is shown once. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, { session, params }) => {
  const groupId = idParam(params.id);
  const b = await body(req, mintBody);
  await assertGroupAdmin(session.userId, groupId);
  const { token, row } = await mintInvite({ kind: 'group', groupId, createdBy: session.userId, maxUses: b.maxUses ?? 1, ttlDays: b.ttlDays ?? 7 });
  // v0.5 mint shape; the token travels only in the URL fragment.
  return created({ invite: row, url: `${process.env.APP_ORIGIN}/invite#${token}` });
});
