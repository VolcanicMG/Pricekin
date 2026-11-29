// S2: no response ever contains a remote image URL; images are served from /api/images/:id only.
// R1: ranking ignores had_affiliate_tag; affiliate/tracking params are stripped from URLs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { ROOT, absent, api, apiRouteFiles, concrete, deepStrings, exportedMethods, has, item, missing, patternOf, product, user } from '../helpers/api';

afterAll(() => pool.end());

const REMOTE_IMG = /^(https?:)?\/\/\S+\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)(\?|#|$)/i;
const IMG_KEY = /image|img|thumb|photo|picture|icon|logo/i;
// 1x1 transparent PNG.
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6300010000050001' + '0d0a2db40000000049454e44ae426082', 'hex');

describe('S2 images', () => {
  it('next.config keeps images.unoptimized: true (no /_next/image proxy)', () => {
    expect(readFileSync(join(ROOT, 'next.config.ts'), 'utf8')).toMatch(/unoptimized:\s*true/);
  });

  it('no API response carries a remote image URL', async () => {
    const viewer = await user();
    const [img] = await query<{ id: string }>(
      `insert into product_images (bytes, content_type, width, height, sha256) values ($1, 'image/png', 1, 1, sha256($1)) returning id`,
      [PNG],
    );
    const tok = `zq${Math.random().toString(36).slice(2, 10)}`;
    const { productId, listingId } = await product({ title: `QA ${tok} Camera`, imageId: img!.id, createdBy: viewer });
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [listingId, viewer.id]);
    await query('insert into watches (user_id, product_id) values ($1, $2)', [viewer.id, productId]);
    const id = await item(viewer);
    await query('update items set product_id = $2 where id = $1', [id, productId]);

    const paths = [
      `/api/products/${productId}`,
      `/api/products/${productId}/history?days=90`,
      `/api/search?q=${tok}%20camera`,
      '/api/listings?mine',
      `/api/items/${id}`,
      ...apiRouteFiles()
        .filter((f) => exportedMethods(f).includes('GET') && !patternOf(f).includes('['))
        .map(patternOf),
    ].filter((p) => has('GET', p));
    const bad: string[] = [];
    for (const p of paths) {
      const r = await api('GET', p, { as: viewer });
      for (const [k, v] of deepStrings(r.json))
        if (REMOTE_IMG.test(v) || (IMG_KEY.test(k) && /^(https?:)?\/\//i.test(v))) bad.push(`${p} ${k}=${v}`);
    }
    expect(bad).toEqual([]);
  });

  it.skipIf(missing('GET /api/images/x'))('/api/images/:id serves stored bytes with a fixed type + nosniff, auth required', async () => {
    const viewer = await user();
    const [img] = await query<{ id: string }>(
      `insert into product_images (bytes, content_type, width, height, sha256) values ($1, 'image/png', 1, 1, sha256($1 || '\\x00'::bytea)) returning id`,
      [PNG],
    );
    const r = await api('GET', `/api/images/${img!.id}`, { as: viewer });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await api('GET', `/api/images/${img!.id}`)).status).toBe(401);
    expect((await api('GET', `/api/images/${concrete('[id]')}`, { as: viewer })).status).toBe(404);
  });
});

describe('R1 no affiliate, no paid ranking', () => {
  it.skipIf(missing('GET /api/search?q=x'))('search order is unchanged when had_affiliate_tag flips', async () => {
    const viewer = await user();
    // Unique token: every test file shares one DB, so a common word would pull in other files' products.
    const tok = `zq${Math.random().toString(36).slice(2, 10)}`;
    const a = await product({ title: `QA ${tok} Speaker`, cents: 3000 });
    const b = await product({ title: `QA ${tok} Speaker`, cents: 3000 });
    const mine = new Set([a.productId, b.productId]);
    const order = async () =>
      ((await api('GET', `/api/search?q=${tok}%20speaker`, { as: viewer })).json?.results ?? [])
        .map((x: { productId: string }) => x.productId)
        .filter((id: string) => mine.has(id));
    await query('update listings set had_affiliate_tag = (id = $1) where id = any($2)', [a.listingId, [a.listingId, b.listingId]]);
    const first = await order();
    await query('update listings set had_affiliate_tag = (id = $1) where id = any($2)', [b.listingId, [a.listingId, b.listingId]]);
    const second = await order();
    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
  });

  const CLEAN = join(ROOT, 'src/lib/ingest/cleanUrl.ts');
  it.skipIf(absent(!existsSync(CLEAN)))('cleanUrl strips every listed affiliate/tracking parameter', async () => {
    const { cleanUrl } = (await import(CLEAN)) as { cleanUrl: (u: string) => { url: string; stripped: boolean } };
    const dirty = [
      'https://www.amazon.com/dp/B000TEST?tag=evil-20&linkCode=ll1&ascsubtag=x&th=1',
      'https://www.ebay.com/itm/123?campid=5338&mkcid=1&mkrid=711&mkevt=1',
      'https://shop.example.com/p?irclickid=a&awc=b&cjevent=c&sscid=d&utm_source=e&utm_medium=f&gclid=g&fbclid=h&color=red',
    ];
    for (const u of dirty) {
      const out = cleanUrl(u);
      const q = new URL(out.url).searchParams;
      for (const p of ['tag', 'linkCode', 'ascsubtag', 'campid', 'mkcid', 'mkrid', 'mkevt', 'irclickid', 'awc', 'cjevent', 'sscid', 'gclid', 'fbclid'])
        expect(q.has(p), `${p} in ${out.url}`).toBe(false);
      expect([...q.keys()].some((k) => k.startsWith('utm_'))).toBe(false);
      expect(out.stripped).toBe(true);
    }
    expect(new URL(cleanUrl(dirty[2]!).url).searchParams.get('color')).toBe('red');
    expect(cleanUrl('https://shop.example.com/p?color=red').stripped).toBe(false);
    for (const bad of ['javascript:alert(1)', 'ftp://x.example/a', 'https://u:p@shop.example.com/']) expect(() => cleanUrl(bad)).toThrow();
  });

  it.skipIf(missing('POST /api/items'))('an item URL with a tag is cleaned and flagged on write', async () => {
    const owner = await user();
    const r = await api('POST', '/api/items', {
      as: owner,
      body: { title: 'QA tagged', url: 'https://www.amazon.com/dp/B000TEST?tag=evil-20', mode: 'solo', groupIds: [] },
    });
    expect(r.status).toBeLessThan(300);
    expect(r.json.cleanedAffiliateTag).toBe(true);
    expect(r.json.url).not.toContain('tag=');
  });
});
