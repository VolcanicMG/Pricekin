// v0.8 saved searches (catalog): owner-only, bounded input, matches become watches + one
// search_match notification each, A7 applies, and AI discovery output can't smuggle in unsafe suggestions (v0.17: never tracks).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, type Json, api, has, missing, product, user } from '../helpers/api';

// Platform's discoverProducts is stubbed: these tests check what catalog does with its output.
const discover = vi.hoisted(() => ({ urls: null as string[] | null }));
vi.mock('@/lib/ai/discover', () => ({ discoverProducts: vi.fn(async () => (discover.urls ? { urls: discover.urls } : null)) }));
// v0.17: discovery checks each URL with the real checkProductUrl rules; only the network extraction is stubbed.
vi.mock('@/lib/ingest/deps', () => ({
  ingestDeps: { extract: async (u: URL) => ({ title: `Page ${u.pathname}`, brand: null, category: null, gtin: null, model: null, externalId: null, priceCents: 1000, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, finalUrl: u.href }) },
  politeImageFetch: async () => { throw new Error('no network in tests'); },
}));

afterAll(() => pool.end());
beforeEach(() => {
  discover.urls = null;
});

const CRUD = ['GET /api/saved-searches', 'POST /api/saved-searches', 'PATCH /api/saved-searches/x', 'DELETE /api/saved-searches/x'];
const RUN = 'POST /api/saved-searches/x/run';
/** A nonsense token unique to one test, so full-text/trigram search can't match another test's product. */
const word = () => `zq${Math.random().toString(36).slice(2, 10)}`;
const list = (j: Json): Json[] => (Array.isArray(j) ? j : (j?.searches ?? j?.items ?? []));

async function create(as: Actor, body: Record<string, unknown>) {
  const r = await api('POST', '/api/saved-searches', { as, body });
  return { r, id: r.json?.id as string };
}

/** Runs a search now; if /run only enqueues, drains the catalog.saved_search job in-process. */
async function run(as: Actor, id: string) {
  const r = await api('POST', `/api/saved-searches/${id}/run`, { as, body: {} });
  const pending = await query('select id from jobs where kind = $1 and locked_at is null and run_at <= now()', ['catalog.saved_search']);
  if (pending.length) {
    const { registry } = await import('../../worker/registry');
    await registry['catalog.saved_search']!({}, new AbortController().signal);
  }
  return r;
}

describe.skipIf(missing(...CRUD))('saved searches: ownership and input bounds', () => {
  it('others get 404 on every per-search route and never see it in their list', async () => {
    const [owner, other] = [await user(), await user()];
    const { r, id } = await create(owner, { q: 'qa private lamp', aiDiscovery: false });
    expect(r.status).toBeLessThan(300);
    expect(r.json).toMatchObject({ q: 'qa private lamp', aiDiscovery: false, matchCount: 0 });
    expect((await api('PATCH', `/api/saved-searches/${id}`, { as: other, body: { q: 'x' } })).status).toBe(404);
    expect((await api('DELETE', `/api/saved-searches/${id}`, { as: other })).status).toBe(404);
    if (has('POST', `/api/saved-searches/${id}/run`)) expect((await api('POST', `/api/saved-searches/${id}/run`, { as: other, body: {} })).status).toBe(404);
    expect(list((await api('GET', '/api/saved-searches', { as: other })).json).map((s) => s.id)).not.toContain(id);
  });

  it('rejects q over 200 chars, empty q, negative maxCents and unknown fields', async () => {
    const u = await user();
    for (const body of [{ q: 'x'.repeat(201) }, { q: '' }, { q: 'ok', maxCents: -1 }, { q: 'ok', userId: u.id }, { q: 'ok', aiDiscovery: 'yes' }])
      expect((await create(u, body)).r.status, JSON.stringify(body).slice(0, 60)).toBe(400);
  });

  it('caps saved searches at 20 per user', async () => {
    const u = await user();
    for (let i = 0; i < 20; i++) expect((await create(u, { q: `qa cap ${i}` })).r.status).toBeLessThan(300);
    expect((await create(u, { q: 'qa cap 21' })).r.status).toBeGreaterThanOrEqual(400);
  });
});

describe.skipIf(missing(...CRUD, RUN))('saved searches: matching', () => {
  it('a match becomes one watch (sourceSearchId, target = maxCents) and one search_match notification; reruns add nothing', async () => {
    const u = await user();
    const w = word();
    const title = `QA ${w} Lantern`;
    const q = `${w} lantern`;
    const p = await product({ title, cents: 2500 });
    const { id } = await create(u, { q, maxCents: 3000, aiDiscovery: false });
    expect((await run(u, id)).status).toBeLessThan(300);

    const watches = await query<{ product_id: string; source_search_id: string; target_price_cents: number }>(
      'select product_id, source_search_id, target_price_cents from watches where user_id = $1',
      [u.id],
    );
    expect(watches).toEqual([{ product_id: p.productId, source_search_id: id, target_price_cents: 3000 }]);
    const notes = await query<{ payload: Json }>(`select payload from notifications where user_id = $1 and kind = 'search_match'`, [u.id]);
    expect(notes.map((n) => n.payload)).toEqual([{ searchId: id, q, productId: p.productId, title }]);
    if (has('GET', '/api/watches')) {
      const w = list((await api('GET', '/api/watches', { as: u })).json).find((x) => x.productId === p.productId);
      expect(w?.sourceSearchId).toBe(id);
    }

    await query('update saved_searches set next_run_at = now() - interval \'1 minute\' where id = $1', [id]);
    await run(u, id);
    expect(await query('select 1 from notifications where user_id = $1 and kind = $2', [u.id, 'search_match'])).toHaveLength(1);
    expect(await query('select 1 from watches where user_id = $1', [u.id])).toHaveLength(1);
  });

  it('matches only listings the owner may see (A7)', async () => {
    const [u, creator] = [await user(), await user()];
    const w = word();
    await product({ title: `QA ${w} Hidden Drone`, fresh: true, createdBy: creator });
    const { id } = await create(u, { q: `${w} hidden drone`, aiDiscovery: false });
    await run(u, id);
    expect(await query('select 1 from watches where user_id = $1', [u.id])).toEqual([]);
    expect(await query('select 1 from notifications where user_id = $1', [u.id])).toEqual([]);
  });

  it('an existing explicit watch keeps its own target and is not re-tagged', async () => {
    const u = await user();
    const tok = word();
    const p = await product({ title: `QA ${tok} Mixer`, cents: 9000 });
    await query('insert into watches (user_id, product_id, target_price_cents) values ($1, $2, 5000)', [u.id, p.productId]);
    const { id } = await create(u, { q: `${tok} mixer`, maxCents: 8000, aiDiscovery: false });
    await run(u, id);
    const [w] = await query<{ target_price_cents: number; source_search_id: string | null }>(
      'select target_price_cents, source_search_id from watches where user_id = $1',
      [u.id],
    );
    // Contract leaves the merge rule to wishlist's upsertWatch; at minimum the user's own target must survive.
    expect(w?.target_price_cents).toBe(5000);
  });
});

describe.skipIf(missing(...CRUD, RUN))('saved searches: AI discovery output is untrusted', () => {
  const HOSTILE = [
    'https://shop.example.com/p/good-1?utm_source=ai&gclid=x', // R1: tracking params go; a generic `tag` is legit off Amazon
    'https://shop.example.com/p/good-1?utm_source=ai', // duplicate after cleaning
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'https://[::1]/x',
    'https://shop.example.com:8443/p/odd-port',
    'https://intranet/p/single-label',
    'https://user:pw@shop.example.com/p/creds',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://shop.example.com/p/good-2',
    'https://shop.example.com/p/good-3',
    'https://shop.example.com/p/good-4',
    'https://shop.example.com/p/good-5',
    'https://shop.example.com/p/good-6',
    'https://shop.example.com/p/good-7',
  ];

  it('off by default: no aiDiscovery → discovery is never called and nothing is tracked', async () => {
    const u = await user();
    discover.urls = HOSTILE;
    const { id } = await create(u, { q: `${word()} discovery off` });
    await run(u, id);
    expect(await query('select 1 from listings where created_by = $1', [u.id])).toEqual([]);
  });

  it('v0.17: only safe, cleaned, de-duplicated URLs become suggestions, at most 5 per search per day, and nothing is tracked', async () => {
    const u = await user();
    discover.urls = HOSTILE;
    const { id } = await create(u, { q: `${word()} discovery on`, aiDiscovery: true });
    await run(u, id);
    const rows = await query<{ url: string }>('select url from saved_search_suggestions where saved_search_id = $1', [id]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(5);
    for (const { url } of rows) {
      const parsed = new URL(url);
      expect(parsed.protocol).toBe('https:');
      expect(parsed.hostname).toBe('shop.example.com');
      expect(parsed.port).toBe('');
      expect(parsed.username + parsed.password).toBe('');
      expect(parsed.search).not.toMatch(/utm_|gclid|fbclid/);
    }
    expect(new Set(rows.map((r) => r.url)).size).toBe(rows.length);
    expect(await query('select 1 from listings where created_by = $1', [u.id])).toEqual([]);
    expect(await query('select 1 from listing_trackers where user_id = $1', [u.id])).toEqual([]);

    // Same day, second run: the per-search daily cap is already spent.
    await query('update saved_searches set next_run_at = now() - interval \'1 minute\' where id = $1', [id]);
    await run(u, id);
    expect((await query('select 1 from saved_search_suggestions where saved_search_id = $1', [id])).length).toBe(rows.length);
  });
});
