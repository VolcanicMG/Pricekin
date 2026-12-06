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
  it('deletes only old images that no product uses', async () => {
    const orphanOld = await img(120);
    const orphanNew = await img(5);
    const onProduct = await img(120);
    await query('insert into products (title, image_id) values ($1, $2)', ['Swept thing', onProduct]);

    expect(await sweepOrphanImages({ batch: 1 })).toBeGreaterThanOrEqual(1);
    expect(await exists(orphanOld)).toBe(false);
    expect(await exists(orphanNew)).toBe(true);
    expect(await exists(onProduct)).toBe(true);
  });

  it('is registered as the catalog.image_sweep job', async () => {
    const old = await img(120);
    await jobs['catalog.image_sweep']!({}, new AbortController().signal);
    expect(await exists(old)).toBe(false);
  });
});
