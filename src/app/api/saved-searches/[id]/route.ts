import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, bool, int, nullable, obj, opt, str } from '@/lib/http/validate';
import { deleteSaved, updateSaved } from '@/lib/savedSearch/store';
import { productIdOr404 as uuidOr404 } from '@/lib/deals/product';

export const PATCH = route({ auth: 'user', rate: 'write' }, async (req, ctx) => {
  const id = uuidOr404(ctx.params.id);
  const i = await body(req, obj({ q: opt(str({ min: 1, max: 200 })), maxCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))), aiDiscovery: opt(bool()) }));
  if (!Object.keys(i).length) throw new HttpError('bad_request', 400, 'nothing to update');
  return updateSaved(ctx.session.userId, id, i);
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (_req, ctx) => {
  await deleteSaved(ctx.session.userId, uuidOr404(ctx.params.id));
});
