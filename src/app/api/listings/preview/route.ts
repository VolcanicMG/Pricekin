import { route } from '@/lib/http/route';
import { body, obj, str, url } from '@/lib/http/validate';
import { readPreview, requestPreview } from '@/lib/ingest/preview';

/** v0.30: read a pasted link now for the item form (worker check, no tracker). `expensive` tier: each one fetches a page. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => requestPreview((await body(req, obj({ url: url() }))).url, ctx.session.userId));

/** v0.30: the preview's state for the ticket POST returned (only its requester; anyone else 404). */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  const t = str({ min: 1, max: 200 })(new URL(req.url).searchParams.get('t') ?? '', 't');
  return readPreview(t, ctx.session.userId);
});
