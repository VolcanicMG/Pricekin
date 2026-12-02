// v0.23: "Add this store" is audited in the same transaction, so a failed audit writes nothing.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as trackRoute from '@/app/api/track/route';
import { pool, query } from '@/lib/db';
import { call, user } from '@/lib/wishlist/testkit';
import { webDeps } from './web';

vi.mock('@/lib/audit/audit', () => ({ audit: async () => { throw new Error('audit insert failed'); } }));

const real = { ...webDeps };
const env = process.env.SEARXNG_URL;
afterAll(async () => {
  Object.assign(webDeps, real);
  if (env === undefined) delete process.env.SEARXNG_URL;
  else process.env.SEARXNG_URL = env;
  await pool.end();
});

describe('attach audit', () => {
  it('rolls the attach back when the audit row cannot be written', async () => {
    process.env.SEARXNG_URL = 'http://searxng.test:8080';
    const me = await user('Audit');
    const [p] = await query<{ id: string }>("insert into products (title, brand) values ('Sony WH-1000XM5 audit', 'Sony') returning id");
    const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url, created_by) values ($1, 'own-audit.example', $2, $3) returning id", [p!.id, `https://own-audit.example/products/${randomUUID()}`, me.id]);
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, me.id]);
    const url = 'https://audit.example/products/sony-wh1000xm5';
    webDeps.check = async (u) => ({ url: u, title: 'Sony WH-1000XM5', brand: 'Sony', priceCents: 100, currency: 'USD', inStock: true, imageUrl: null, retailer: 'audit.example', externalId: null, checkedAt: new Date().toISOString() });
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await call(trackRoute.POST, me, { body: { url, productId: p!.id } });
    warn.mockRestore();
    expect(r.status).toBe(500);
    expect(await query('select 1 from listings where url = $1', [url])).toEqual([]);
    await query('delete from products where id = $1', [p!.id]);
  });
});
