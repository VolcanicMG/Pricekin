/** Hard caps from S2 (mirrored by `product_images` CHECKs). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_DIM = 4096;

export type ImageInfo = { contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif'; width: number; height: number };

const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => u16le(b, i) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] ?? 0) * 2 ** 24) + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0));
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

function jpeg(b: Uint8Array): ImageInfo | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { contentType: 'image/jpeg', height: u16be(b, i + 5), width: u16be(b, i + 7) };
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    i += 2 + u16be(b, i + 2);
  }
  return null;
}

function png(b: Uint8Array): ImageInfo | null {
  if (b.length < 24 || ascii(b, 12, 4) !== 'IHDR') return null;
  return { contentType: 'image/png', width: u32be(b, 16), height: u32be(b, 20) };
}

function webp(b: Uint8Array): ImageInfo | null {
  const kind = ascii(b, 12, 4);
  if (kind === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { contentType: 'image/webp', width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (kind === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    return {
      contentType: 'image/webp',
      width: 1 + (b[21]! | ((b[22]! & 0x3f) << 8)),
      height: 1 + ((b[22]! >> 6) | (b[23]! << 2) | ((b[24]! & 0x0f) << 10)),
    };
  }
  if (kind === 'VP8X' && b.length >= 30) return { contentType: 'image/webp', width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return null;
}

function avif(b: Uint8Array): ImageInfo | null {
  const end = Math.min(b.length, u32be(b, 0) > 7 ? Math.min(u32be(b, 0), 64) : 64);
  const brands = [ascii(b, 8, 4)];
  for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(b, i, 4));
  if (!brands.some((x) => x === 'avif' || x === 'avis')) return null;
  // largest ispe (image spatial extents) anywhere in the buffer (<= 2 MB, linear): a decoy early can't hide a big one
  let best: { w: number; h: number } | null = null;
  const lim = b.length - 15;
  for (let i = 0; i < lim; i++) {
    if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) {
      const w = u32be(b, i + 8);
      const h = u32be(b, i + 12);
      if (!best || w * h > best.w * best.h) best = { w, h };
    }
  }
  return best ? { contentType: 'image/avif', width: best.w, height: best.h } : null;
}

/**
 * S2: identifies JPEG/PNG/WebP/AVIF by magic bytes (never SVG/HTML/GIF, never the declared type)
 * and reads dimensions from the header. Does not enforce size caps; see `acceptImage`.
 * @returns Type and dimensions, or null for anything else or a malformed header.
 */
export function sniff(b: Uint8Array): ImageInfo | null {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return png(b);
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return webp(b);
  if (ascii(b, 4, 4) === 'ftyp') return avif(b);
  return null;
}

/**
 * `sniff` plus the S2 caps: <= 2 MB and 1..4096 px per side.
 * @returns Image info, or null if it must be rejected.
 */
export function acceptImage(b: Uint8Array): ImageInfo | null {
  if (b.length > MAX_IMAGE_BYTES) return null;
  const i = sniff(b);
  if (!i || i.width < 1 || i.height < 1 || i.width > MAX_IMAGE_DIM || i.height > MAX_IMAGE_DIM) return null;
  return i;
}
