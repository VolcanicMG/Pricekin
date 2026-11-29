import { afterAll, describe, expect, it } from 'vitest';
import { createSession } from '@/lib/auth/session';
import { GET as getImage } from '@/app/api/images/[id]/route';
import { pool, query } from '@/lib/db';
import { imageJob } from '@/lib/ingest/jobs';
import { acceptImage, MAX_IMAGE_BYTES, sniff } from './sniff';
import { downloadImage, ImageRejected, storeImage } from './store';

afterAll(() => pool.end());

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const png = (w: number, h: number) => new Uint8Array([0x89, ...ascii('PNG'), 13, 10, 26, 10, ...be32(13), ...ascii('IHDR'), ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
const jpeg = (w: number, h: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const webpLossy = (w: number, h: number) =>
  new Uint8Array([...ascii('RIFF'), 30, 0, 0, 0, ...ascii('WEBP'), ...ascii('VP8 '), 10, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, w & 255, w >> 8, h & 255, h >> 8, 0, 0]);
const webpLossless = (w: number, h: number) => {
  const a = w - 1;
  const b = h - 1;
  return new Uint8Array([...ascii('RIFF'), 30, 0, 0, 0, ...ascii('WEBP'), ...ascii('VP8L'), 5, 0, 0, 0, 0x2f, a & 255, ((a >> 8) & 0x3f) | ((b & 3) << 6), (b >> 2) & 255, (b >> 10) & 15, 0, 0, 0, 0]);
};
const webpExt = (w: number, h: number) =>
  new Uint8Array([...ascii('RIFF'), 30, 0, 0, 0, ...ascii('WEBP'), ...ascii('VP8X'), 10, 0, 0, 0, 0, 0, 0, 0, (w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16, (h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16, 0, 0]);
const avif = (w: number, h: number) =>
  new Uint8Array([...be32(24), ...ascii('ftyp'), ...ascii('avif'), 0, 0, 0, 0, ...ascii('avif'), ...ascii('mif1'), ...be32(20), ...ascii('ispe'), 0, 0, 0, 0, ...be32(w), ...be32(h)]);
const text = (s: string) => new TextEncoder().encode(s);

describe('sniff', () => {
  it.each([
    ['png', png(640, 480), 'image/png', 640, 480],
    ['jpeg', jpeg(800, 600), 'image/jpeg', 800, 600],
    ['webp lossy', webpLossy(320, 200), 'image/webp', 320, 200],
    ['webp lossless', webpLossless(1000, 777), 'image/webp', 1000, 777],
    ['webp extended', webpExt(4096, 1234), 'image/webp', 4096, 1234],
    ['avif', avif(1200, 900), 'image/avif', 1200, 900],
  ])('%s', (_n, bytes, type, w, h) => {
    expect(sniff(bytes)).toEqual({ contentType: type, width: w, height: h });
  });

  it('never accepts SVG, HTML, GIF, PDF or text, whatever it claims to be', () => {
    for (const s of [
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<!doctype html><html><body><script>alert(1)</script></body></html>',
      'GIF89a\x01\x00\x01\x00\x00\x00\x00;;;;;;;;',
      '%PDF-1.7 aaaaaaaaaaaaaaaaaaaa',
      'just some text pretending to be a jpeg.jpg',
    ]) expect(sniff(text(s)), s.slice(0, 20)).toBeNull();
  });

  it('rejects truncated or malformed headers instead of throwing', () => {
    expect(sniff(png(10, 10).subarray(0, 18))).toBeNull();
    expect(sniff(jpeg(10, 10).subarray(0, 12))).toBeNull();
    expect(sniff(new Uint8Array(0))).toBeNull();
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('I4-1: AVIF dimension decoys', () => {
  it('I4-1: a small early ispe cannot hide a huge one past 64 KB', () => {
    const decoy = avif(10, 10);
    const real = avif(9000, 9000);
    const b = new Uint8Array(decoy.length + 100_000 + real.length);
    b.set(decoy);
    b.set(real, decoy.length + 100_000);
    expect(sniff(b)).toMatchObject({ width: 9000, height: 9000 });
    expect(acceptImage(b)).toBeNull();
  });
});

describe('I4-2: AVIF max width/height are taken separately', () => {
  it('I4-2: tall decoy plus wide decoy cannot hide a >4096 side behind a small area', () => {
    const a = avif(5000, 10);
    const bb = avif(10, 5000);
    const b = new Uint8Array(a.length + bb.length);
    b.set(a);
    b.set(bb, a.length);
    expect(sniff(b)).toMatchObject({ width: 5000, height: 5000 });
    expect(acceptImage(b)).toBeNull();
  });
});

describe('acceptImage caps', () => {
  it('rejects > 4096 px, zero dimension and > 2 MB', () => {
    expect(acceptImage(png(4096, 4096))).not.toBeNull();
    expect(acceptImage(png(4097, 10))).toBeNull();
    expect(acceptImage(jpeg(10, 5000))).toBeNull();
    expect(acceptImage(png(0, 10))).toBeNull();
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set(png(10, 10));
    expect(acceptImage(big)).toBeNull();
    const ok = new Uint8Array(MAX_IMAGE_BYTES);
    ok.set(png(10, 10));
    expect(acceptImage(ok)).not.toBeNull();
  });
});

describe('storeImage / downloadImage', () => {
  it('dedupes identical bytes by sha256 and rejects bad input', async () => {
    const bytes = png(33 + (Date.now() % 100), 22);
    const a = await storeImage(bytes);
    expect(await storeImage(new Uint8Array(bytes))).toBe(a);
    await expect(storeImage(text('<svg/>'.padEnd(40)))).rejects.toBeInstanceOf(ImageRejected);
    await expect(storeImage(png(5000, 5000))).rejects.toBeInstanceOf(ImageRejected);
  });

  it('refuses oversize downloads (declared or actual) and ignores the declared type', async () => {
    const mk = (b: Uint8Array, h: Record<string, string> = {}) => async () => new Response(b as BodyInit, { headers: h });
    await expect(downloadImage('https://x.test/a', mk(new Uint8Array(10), { 'content-length': String(MAX_IMAGE_BYTES + 5) }))).rejects.toBeInstanceOf(ImageRejected);
    await expect(downloadImage('https://x.test/a', mk(new Uint8Array(MAX_IMAGE_BYTES + 1)))).rejects.toBeInstanceOf(ImageRejected);
    const got = await downloadImage('https://x.test/a', mk(png(4, 4), { 'content-type': 'image/svg+xml' }));
    expect(sniff(got)?.contentType).toBe('image/png');
  });
});

describe('catalog.image job', () => {
  const prod = async () => (await query<{ id: string }>("insert into products (title) values ('img') returning id"))[0]!.id;
  const sig = new AbortController().signal;
  const imageOf = async (id: string) => (await query<{ image_id: string | null }>('select image_id from products where id = $1', [id]))[0]!.image_id;

  it('stores the image and sets image_id once', async () => {
    const id = await prod();
    const bytes = jpeg(120 + (Date.now() % 50), 90);
    let calls = 0;
    const h = imageJob(async () => (calls++, new Response(bytes)));
    await h({ productId: id, url: 'https://cdn.test/a.jpg' }, sig);
    const img = await imageOf(id);
    expect(img).not.toBeNull();
    await h({ productId: id, url: 'https://cdn.test/a.jpg' }, sig);
    expect(calls).toBe(1);
  });

  it('ends quietly on SVG/HTML payloads, but retries transient errors', async () => {
    const id = await prod();
    await imageJob(async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.padEnd(64)))({ productId: id, url: 'https://cdn.test/a.svg' }, sig);
    expect(await imageOf(id)).toBeNull();
    await expect(imageJob(async () => { throw new Error('socket hang up'); })({ productId: id, url: 'https://cdn.test/a.png' }, sig)).rejects.toThrow('socket');
    await expect(imageJob(async () => new Response())({ productId: 'nope', url: 'https://cdn.test/a.png' }, sig)).rejects.toThrow(/bad payload/);
    await expect(imageJob(async () => new Response())({ productId: id, url: 'file:///etc/passwd' }, sig)).rejects.toThrow(/bad payload/);
  });
});

describe('GET /api/images/:id', () => {
  let n = 0;
  async function cookie() {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`img${++n}-${Date.now()}@t`]);
    return `__Host-pk_session=${(await createSession(u!.id)).token}`;
  }
  const get = (c: string | undefined, id: string) => getImage(new Request('http://x/api/images/x', { headers: c ? { cookie: c } : {} }), { params: Promise.resolve({ id }) });

  it('serves stored bytes with the DB content type, nosniff and no-store; 404 otherwise', async () => {
    const bytes = png(21 + (Date.now() % 90), 7);
    const id = await storeImage(bytes);
    const c = await cookie();
    const r = await get(c, id);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
    expect((await get(c, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await get(c, 'not-a-uuid')).status).toBe(404);
    expect((await get(c, "1' or '1'='1")).status).toBe(404);
    expect((await get(undefined, id)).status).toBe(401);
  });
});
