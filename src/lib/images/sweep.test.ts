import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { jobs } from '@/lib/ingest/jobs';
import { pool, query } from '@/lib/db';
import { sweepOrphanImages } from './sweep';

afterAll(() => pool.end());

/** One stored image row, `ageMin` minutes old. */
async function img(ageMin: number): Promise<string> {
  const [r] = await query<{ id: string }>(
    "insert into product_images (bytes, content_type, width, height, sha256, created_at) values ($1, 'image/png', 1, 1, $2, now() - make_interval(mins => $3::int)) returning id",
    [Buffer.from([1, 2, 3]), randomBytes(32), ageMin],
  );
  return r!.id;
}
const exists = async (id: string) => (await query('select 1 from product_images where id = $1', [id])).length === 1;

describe('sweepOrphanImages (v0.17)', () => {
  it('deletes only old images that no product and no open suggestion use', async () => {
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'S', 'x', 'active', 'member') returning id", [`sweep${Date.now()}@test`]);
    const [s] = await query<{ id: string }>("insert into saved_searches (user_id, q) values ($1, 'sweep') returning id", [u!.id]);
    const orphanOld = await img(120);
    const orphanNew = await img(5);
    const onProduct = await img(120);
    const onOpen = await img(120);
    const onDismissed = await img(120);
    await query('insert into products (title, image_id) values ($1, $2)', ['Swept thing', onProduct]);
    const sugg = (url: string, image: string, status: string) =>
      query("insert into saved_search_suggestions (saved_search_id, url, title, retailer, price_cents, in_stock, image_id, status) values ($1, $2, 'T', 'r.example', 1, true, $3, $4)", [s!.id, url, image, status]);
    await sugg('https://r.example/1', onOpen, 'new');
    await sugg('https://r.example/2', onDismissed, 'dismissed');

    expect(await sweepOrphanImages({ batch: 1 })).toBeGreaterThanOrEqual(2); // batched: keeps going past one row
    expect(await exists(orphanOld)).toBe(false);
    expect(await exists(onDismissed)).toBe(false);
    expect(await exists(orphanNew)).toBe(true);
    expect(await exists(onProduct)).toBe(true);
    expect(await exists(onOpen)).toBe(true);
    const [d] = await query<{ image_id: string | null }>("select image_id from saved_search_suggestions where url = 'https://r.example/2'");
    expect(d!.image_id).toBeNull();
  });

  it('is registered as the catalog.image_sweep job', async () => {
    const old = await img(120);
    await jobs['catalog.image_sweep']!({}, new AbortController().signal);
    expect(await exists(old)).toBe(false);
  });
});
