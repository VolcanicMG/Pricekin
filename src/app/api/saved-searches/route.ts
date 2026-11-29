import { route } from '@/lib/http/route';
import { body, bool, int, nullable, obj, opt, str } from '@/lib/http/validate';
import { createSaved, listSaved } from '@/lib/savedSearch/store';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => listSaved(ctx.session.userId));

export const POST = route({ auth: 'user', rate: 'write' }, async (req, ctx) => {
  const i = await body(req, obj({ q: str({ min: 1, max: 200 }), maxCents: opt(nullable(int({ min: 0, max: 1_000_000_000 }))), aiDiscovery: opt(bool()) }));
  return Response.json(await createSaved(ctx.session.userId, i), { status: 201 });
});
