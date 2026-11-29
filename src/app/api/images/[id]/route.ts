import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** S2: stored product image with a fixed, DB-held Content-Type and nosniff. */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => {
  const id = ctx.params.id ?? '';
  if (!UUID.test(id)) throw new HttpError('not_found');
  const [img] = await query<{ bytes: Buffer; content_type: string }>('select bytes, content_type from product_images where id = $1', [id]);
  if (!img) throw new HttpError('not_found');
  return new Response(new Uint8Array(img.bytes), {
    headers: {
      'Content-Type': img.content_type,
      'Content-Length': String(img.bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
});
