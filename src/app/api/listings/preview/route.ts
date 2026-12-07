import { route } from '@/lib/http/route';
import { HttpError } from '@/lib/http/errors';
import { body, obj, url } from '@/lib/http/validate';
import { readPreview, requestPreview } from '@/lib/ingest/preview';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** v0.30: read a pasted link now for the item form (worker job, private preview row). `expensive` tier: each one fetches a page. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (req, ctx) => requestPreview((await body(req, obj({ url: url() }))).url, ctx.session.userId));

/** v0.30: the preview POST returned (only its requester, for 10 minutes; anyone else 404). */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  if (!UUID.test(t)) throw new HttpError('not_found', 404);
  return readPreview(t, ctx.session.userId);
});
