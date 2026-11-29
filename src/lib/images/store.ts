import { createHash } from 'node:crypto';
import { query, type Db } from '@/lib/db';
import { acceptImage, MAX_IMAGE_BYTES } from './sniff';

/** Image bytes failed the S2 checks (type, size or dimensions). */
export class ImageRejected extends Error {}

/** Fetch shape shared by `safeFetch` and `politeFetch`. */
export type ImageFetch = (url: string, opts?: { maxBytes?: number; signal?: AbortSignal }) => Promise<Response>;

/**
 * Validates (S2) and stores image bytes, deduplicating by sha256.
 * @returns The `product_images.id`.
 * @throws ImageRejected if the bytes are not an acceptable JPEG/PNG/WebP/AVIF.
 */
export async function storeImage(bytes: Uint8Array, db?: Db): Promise<string> {
  const info = acceptImage(bytes);
  if (!info) throw new ImageRejected('unsupported or oversized image');
  const sha = createHash('sha256').update(bytes).digest();
  const [row] = await query<{ id: string }>(
    `insert into product_images (bytes, content_type, width, height, sha256) values ($1, $2, $3, $4, $5)
     on conflict (sha256) do nothing returning id`,
    [Buffer.from(bytes), info.contentType, info.width, info.height, sha],
    db,
  );
  if (row) return row.id;
  return (await query<{ id: string }>('select id from product_images where sha256 = $1', [sha], db))[0]!.id;
}

/**
 * Downloads an image through an injected fetch with a 2 MB cap; the response's own type is ignored.
 * @throws ImageRejected if it is declared or turns out larger than the cap.
 */
export async function downloadImage(url: string, fetch: ImageFetch, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { maxBytes: MAX_IMAGE_BYTES + 1, signal });
  if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) {
    void res.body?.cancel().catch(() => {});
    throw new ImageRejected('image too large');
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new ImageRejected('image too large');
  return bytes;
}
