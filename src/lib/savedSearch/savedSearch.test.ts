import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '@/lib/auth/session';
import { pool, query } from '@/lib/db';
import { GET as list, POST as create } from '@/app/api/saved-searches/route';
import { DELETE as del, PATCH as patch } from '@/app/api/saved-searches/[id]/route';
import { POST as runNow } from '@/app/api/saved-searches/[id]/run/route';
import { jobs as ingestJobs } from '@/lib/ingest/jobs';
import { trackUrl } from '@/lib/ingest/track';
import { GET as listSugg } from '@/app/api/saved-searches/suggestions/route';
import { DELETE as dismissSugg } from '@/app/api/saved-searches/suggestions/[sid]/route';
import { POST as trackSugg } from '@/app/api/saved-searches/suggestions/[sid]/track/route';
import { CheckRefused, type CheckedPage } from '@/lib/ingest/checkUrl';
import { runSavedSearch, type DueSearch } from './run';
import { deleteSavedSearchesForUser } from './searches';
import { seams } from './seams';

afterAll(() => pool.end());
afterEach(() => vi.restoreAllMocks());

/** v0.17: discovery checks pages through this seam; tests answer with a verified page per URL (bad URLs refused). */
function fakeChecks() {
  vi.spyOn(seams, 'storePageImage').mockResolvedValue(null);
  return vi.spyOn(seams, 'checkProductUrl').mockImplementation(async (url): Promise<CheckedPage> => {
    if (!/^https:\/\//.test(url)) throw new CheckRefused('bad_url');
    const u = new URL(url);
    return { url: u.href, title: `Page ${u.pathname}`, priceCents: 1234, currency: 'USD', inStock: true, imageUrl: null, retailer: u.hostname, externalId: null, checkedAt: new Date().toISOString() };
  });
}
const sctx = (sid: string) => ({ params: Promise.resolve({ sid }) });

const ORIGIN = process.env.APP_ORIGIN!;
let n = 0;
async function user(): Promise<{ id: string; ck: string }> {
  const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`ss${++n}@test`]);
  return { id: u!.id, ck: `__Host-pk_session=${(await createSession(u!.id)).token}` };
}
const req = (method: string, path: string, ck: string, b?: unknown) =>
  new Request(`http://x${path}`, { method, headers: { cookie: ck, origin: ORIGIN, 'x-pricekin': '1', 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ZERO = '00000000-0000-4000-8000-000000000000';

/** A product with one priced listing; backdated 31 d (visible to all) unless `createdBy` is given (fresh). */
async function prod(title: string, price: number, createdBy: string | null = null): Promise<{ id: string; listing: string }> {
  const [p] = await query<{ id: string }>('insert into products (title) values ($1) returning id', [title]);
  const [l] = await query<{ id: string }>(
    "insert into listings (product_id, retailer, url, created_by, created_at) values ($1, $2, $3, $4, now() - make_interval(days => $5::int)) returning id",
    [p!.id, `r${++n}.example`, `https://r${n}.example/p/${n}`, createdBy, createdBy ? 0 : 31],
  );
  await query('insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), $2, true)', [l!.id, price]);
  return { id: p!.id, listing: l!.id };
}
async function saved(userId: string, q: string, o: { maxCents?: number; ai?: boolean } = {}): Promise<DueSearch> {
  const [r] = await query<DueSearch>('insert into saved_searches (user_id, q, max_cents, ai_discovery) values ($1, $2, $3, $4) returning id, user_id, q, max_cents, ai_discovery', [userId, q, o.maxCents ?? null, o.ai ?? false]);
  return r!;
}

describe('saved-searches API', () => {
  it('CRUD, authz 404 and the 20 cap', async () => {
    const a = await user();
    const b = await user();
    const res = await create(req('POST', '/x', a.ck, { q: 'laptop', maxCents: 50000, aiDiscovery: true }));
    expect(res.status).toBe(201);
    const s = await res.json();
    expect(s).toMatchObject({ q: 'laptop', maxCents: 50000, aiDiscovery: true, matchCount: 0 });
    expect((await (await list(req('GET', '/x', a.ck))).json()).map((x: { id: string }) => x.id)).toEqual([s.id]);
    expect(await (await list(req('GET', '/x', b.ck))).json()).toEqual([]);

    expect((await patch(req('PATCH', '/x', b.ck, { q: 'hack' }), ctx(s.id))).status).toBe(404);
    expect((await del(req('DELETE', '/x', b.ck), ctx(s.id))).status).toBe(404);
    expect((await runNow(req('POST', '/x', b.ck), ctx(s.id))).status).toBe(404);
    expect((await patch(req('PATCH', '/x', a.ck, { q: 'x', bogus: 1 }), ctx(s.id))).status).toBe(400);
    expect((await patch(req('PATCH', '/x', a.ck, {}), ctx(s.id))).status).toBe(400);
    expect((await create(req('POST', '/x', a.ck, { q: '' }))).status).toBe(400);
    expect((await create(req('POST', '/x', a.ck, { q: 'x'.repeat(201) }))).status).toBe(400);
    const upd = await (await patch(req('PATCH', '/x', a.ck, { q: 'desktop', maxCents: null }), ctx(s.id))).json();
    expect(upd).toMatchObject({ q: 'desktop', maxCents: null, aiDiscovery: true });
    expect((await patch(req('PATCH', '/x', a.ck, { q: 'x' }), ctx(ZERO))).status).toBe(404);
    expect((await del(req('DELETE', '/x', a.ck), ctx(s.id))).status).toBe(204);
    expect((await del(req('DELETE', '/x', a.ck), ctx(s.id))).status).toBe(404);

    for (let i = 0; i < 20; i++) expect((await create(req('POST', '/x', b.ck, { q: `q${i}` }))).status).toBe(201);
    expect((await create(req('POST', '/x', b.ck, { q: 'one more' }))).status).toBe(409);
  });
});

describe('runSavedSearch', () => {
  it('records hits, watches and one notification per new match; reruns are quiet; schedule advances', async () => {
    // a word sharing no trigrams with other suites' products ('hitzorb' fuzzy-matched e.g. 'Getzorb Fan', word_similarity 0.5)
    const o = await user();
    const p1 = await prod('Vexqulm alpha', 1000);
    const p2 = await prod('Vexqulm beta', 9000);
    const s = await saved(o.id, 'vexqulm', { maxCents: 5000 });
    const upsert = vi.spyOn(seams, 'upsertWatch');
    const notify = vi.spyOn(seams, 'notify');

    expect(await runSavedSearch(s)).toEqual({ newMatches: 1 });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(o.id, p1.id, 5000, s.id, expect.anything());
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(o.id, 'search_match', { searchId: s.id, q: 'vexqulm', productId: p1.id, title: 'Vexqulm alpha' }, expect.anything());
    expect(await query('select 1 from saved_search_hits where saved_search_id = $1 and product_id = $2', [s.id, p2.id])).toHaveLength(0);

    expect(await runSavedSearch(s)).toEqual({ newMatches: 0 });
    expect(notify).toHaveBeenCalledTimes(1);
    const [row] = await query<{ ahead: boolean; ran: boolean }>("select next_run_at > now() + interval '23 hours' as ahead, last_run_at is not null as ran from saved_searches where id = $1", [s.id]);
    expect(row).toEqual({ ahead: true, ran: true });
  });

  it('manual run route returns newMatches', async () => {
    const o = await user();
    await prod('Runzibar gizmo', 100);
    const s = await saved(o.id, 'runzibar');
    const res = await runNow(req('POST', '/x', o.ck), ctx(s.id));
    expect(await res.json()).toEqual({ newMatches: 1 });
  });

  it('V8-1: a product tracked only by another user <30 d ago never matches my (saved) search', async () => {
    const o = await user();
    const other = await user();
    await prod('Secretzor widget', 100, other.id);
    const s = await saved(o.id, 'secretzor');
    const notify = vi.spyOn(seams, 'notify');
    expect(await runSavedSearch(s)).toEqual({ newMatches: 0 });
    expect(notify).not.toHaveBeenCalled();
    expect(await query('select 1 from saved_search_hits where saved_search_id = $1', [s.id])).toHaveLength(0);
    await query("update listings set created_at = now() - interval '31 days' where created_by = $1", [other.id]);
    expect(await runSavedSearch(s)).toEqual({ newMatches: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('caps new matches per run at 20', async () => {
    const o = await user();
    for (let i = 0; i < 25; i++) await prod(`Floodium unit ${i}`, 100 + i);
    const s = await saved(o.id, 'floodium');
    expect((await runSavedSearch(s)).newMatches).toBe(20);
    expect((await runSavedSearch(s)).newMatches).toBe(5);
  });
});

describe('AI discovery', () => {
  it('is not called when aiDiscovery is off; null from discovery still runs matching', async () => {
    const o = await user();
    await prod('Discoverium thing', 100);
    const disc = vi.spyOn(seams, 'discoverProducts');
    expect(await runSavedSearch(await saved(o.id, 'discoverium'))).toEqual({ newMatches: 1 });
    expect(disc).not.toHaveBeenCalled();
    const s2 = await saved(o.id, 'discoverium', { ai: true });
    expect(await runSavedSearch(s2)).toEqual({ newMatches: 1 });
    expect(disc).toHaveBeenCalledWith('discoverium', o.id);
  });

  it('v0.17: stores at most 5 suggestions per search per day (DB-counted), ignoring bad URLs, and never tracks', async () => {
    const o = await user();
    const urls = ['not a url', ...Array.from({ length: 8 }, (_, i) => `https://disc${i}.example/product/${i}`)];
    vi.spyOn(seams, 'discoverProducts').mockResolvedValue({ urls });
    fakeChecks();
    const s = await saved(o.id, 'nomatchiumzzz', { ai: true });
    const listingsBefore = (await query('select id from listings')).length;
    await runSavedSearch(s);
    const count = async () => Number((await query<{ c: string }>('select count(*) as c from saved_search_suggestions where saved_search_id = $1', [s.id]))[0]!.c);
    expect(await count()).toBe(5);
    const [row] = await query<{ discovered_count: number }>('select discovered_count from saved_searches where id = $1', [s.id]);
    expect(row!.discovered_count).toBe(5);
    await runSavedSearch(s);
    expect(await count()).toBe(5);
    // no auto-tracking: no trackers, no listings, no products
    expect(await query('select 1 from listing_trackers where user_id = $1', [o.id])).toHaveLength(0);
    expect((await query('select id from listings')).length).toBe(listingsBefore);
  });
});

describe('v0.17 suggestions', () => {
  async function withSuggestion() {
    const o = await user();
    vi.spyOn(seams, 'discoverProducts').mockResolvedValue({ urls: [`https://sugg${++n}.example/product/1`] });
    fakeChecks();
    const s = await saved(o.id, 'nomatchsuggzzz', { ai: true });
    await runSavedSearch(s);
    const cards = await (await listSugg(req('GET', '/x', o.ck))).json();
    return { o, s, cards };
  }
  it('are listed only to the owner, as verified cards', async () => {
    const { o, s, cards } = await withSuggestion();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ searchId: s.id, q: 'nomatchsuggzzz', kind: 'page', productId: null, priceCents: 1234, inStock: true, storeUrl: expect.stringMatching(/^https:\/\/sugg\d+\.example\/product\/1$/) });
    const other = await user();
    expect(await (await listSugg(req('GET', '/x', other.ck))).json()).toEqual([]);
    expect((await trackSugg(req('POST', '/x', other.ck), sctx(cards[0].suggestionId))).status).toBe(404);
    expect((await dismissSugg(req('DELETE', '/x', other.ck), sctx(cards[0].suggestionId))).status).toBe(404);
    expect(await query('select 1 from listing_trackers where user_id = $1', [o.id])).toHaveLength(0);
  });
  it('Track creates the tracker (owner choice) and closes the suggestion', async () => {
    const { o, cards } = await withSuggestion();
    const res = await trackSugg(req('POST', '/x', o.ck), sctx(cards[0].suggestionId));
    expect(res.status).toBe(200);
    expect(await query('select 1 from listing_trackers t join listings l on l.id = t.listing_id where t.user_id = $1 and l.url = $2', [o.id, cards[0].storeUrl])).toHaveLength(1);
    expect(await (await listSugg(req('GET', '/x', o.ck))).json()).toEqual([]);
    expect((await trackSugg(req('POST', '/x', o.ck), sctx(cards[0].suggestionId))).status).toBe(404);
  });
  it('Dismiss hides it and the same URL is never suggested again for that search', async () => {
    const { o, s, cards } = await withSuggestion();
    expect((await dismissSugg(req('DELETE', '/x', o.ck), sctx(cards[0].suggestionId))).status).toBe(204);
    vi.spyOn(seams, 'discoverProducts').mockResolvedValue({ urls: [cards[0].storeUrl] });
    await query('update saved_searches set discovered_on = null, discovered_count = 0 where id = $1', [s.id]);
    await runSavedSearch(s);
    expect(await (await listSugg(req('GET', '/x', o.ck))).json()).toEqual([]);
    expect(await query('select 1 from listing_trackers where user_id = $1', [o.id])).toHaveLength(0);
  });
});

describe('C10 inactive users and discovery slots', () => {
  for (const status of ['deleted', 'suspended']) {
    it(`C10-1: a ${status} user's saved search never runs or calls discovery`, async () => {
      const o = await user();
      await prod(`Ghostium ${status}`, 100);
      const s = await saved(o.id, `ghostium ${status}`, { ai: true });
      await query('update users set status = $2 where id = $1', [o.id, status]);
      const disc = vi.spyOn(seams, 'discoverProducts');
      await ingestJobs['catalog.saved_search']!({}, new AbortController().signal);
      expect(disc).not.toHaveBeenCalled();
      expect(await query('select 1 from saved_search_hits where saved_search_id = $1', [s.id])).toHaveLength(0);
      const [row] = await query<{ ran: boolean }>('select last_run_at is not null as ran from saved_searches where id = $1', [s.id]);
      expect(row!.ran).toBe(false);
    });
  }

  it('deleteSavedSearchesForUser removes searches and hits, nulls watch source', async () => {
    const o = await user();
    const p = await prod('Wipezilla thing', 100);
    const s = await saved(o.id, 'wipezilla');
    await runSavedSearch(s);
    expect(await query('select 1 from saved_search_hits where saved_search_id = $1', [s.id])).toHaveLength(1);
    // The real upsertWatch may already have created this row; the shim doesn't.
    await query(
      `insert into watches (user_id, product_id, source_search_id) values ($1, $2, $3)
       on conflict (user_id, product_id) do update set source_search_id = excluded.source_search_id`,
      [o.id, p.id, s.id],
    );
    await deleteSavedSearchesForUser(o.id, pool);
    expect(await query('select 1 from saved_searches where user_id = $1', [o.id])).toHaveLength(0);
    expect(await query('select 1 from saved_search_hits where saved_search_id = $1', [s.id])).toHaveLength(0);
    const [w] = await query<{ source_search_id: string | null }>('select source_search_id from watches where user_id = $1 and product_id = $2', [o.id, p.id]);
    expect(w!.source_search_id).toBeNull();
  });

  it('C10-2: concurrent runs cannot exceed 5 new suggestions; slots of duplicate/failed ones are released', async () => {
    const o = await user();
    const urls = Array.from({ length: 10 }, (_, i) => `https://conc${i}.example/product/${i}`);
    vi.spyOn(seams, 'discoverProducts').mockResolvedValue({ urls });
    fakeChecks();
    const s = await saved(o.id, 'nomatchconcurrentzzz', { ai: true });
    await Promise.all([runSavedSearch(s), runSavedSearch(s)]);
    const [t] = await query<{ c: string }>('select count(*) as c from saved_search_suggestions where saved_search_id = $1', [s.id]);
    const [row] = await query<{ discovered_count: number }>('select discovered_count from saved_searches where id = $1', [s.id]);
    expect(Number(t!.c)).toBeLessThanOrEqual(5);
    expect(row!.discovered_count).toBeLessThanOrEqual(5);
    // Both runs share one URL list: a run whose insert lost the race releases its slot, so the count is exact.
    expect(row!.discovered_count).toBe(Number(t!.c));
  });
});

describe('catalog.saved_search job', () => {
  it('runs due searches once, pushes next_run_at a day out, and stops on abort', async () => {
    const o = await user();
    await prod('Quibblor unit', 100);
    const s = await saved(o.id, 'quibblor');
    await query("update saved_searches set next_run_at = now() + interval '1 day' where id <> $1", [s.id]); // leftovers from other tests
    const notify = vi.spyOn(seams, 'notify');
    const handler = ingestJobs['catalog.saved_search']!;
    await handler({}, new AbortController().signal);
    expect(notify).toHaveBeenCalledTimes(1);
    const [row] = await query<{ ahead: boolean }>("select next_run_at > now() + interval '23 hours' as ahead from saved_searches where id = $1", [s.id]);
    expect(row!.ahead).toBe(true);
    await handler({}, new AbortController().signal);
    expect(notify).toHaveBeenCalledTimes(1);

    const s2 = await saved(o.id, 'quibblor');
    await query("update saved_searches set next_run_at = now() + interval '1 day' where id <> $1", [s2.id]);
    const ac = new AbortController();
    ac.abort();
    await handler({}, ac.signal);
    const [due] = await query<{ ran: boolean }>('select last_run_at is not null as ran from saved_searches where id = $1', [s2.id]);
    expect(due!.ran).toBe(false);
  });
});

describe('round 2 (L2)', () => {
  const dueAll = () => query("update saved_searches set next_run_at = now() + interval '1 day'"); // park leftovers from other tests

  it('L2-1: an abort mid-run leaves the aborted and the unclaimed searches due, not pushed a day out', async () => {
    const o = await user();
    await dueAll();
    const [a, b, c] = [await saved(o.id, 'l2one', { ai: true }), await saved(o.id, 'l2two'), await saved(o.id, 'l2three')];
    for (const [i, x] of [a, b, c].entries()) await query("update saved_searches set next_run_at = now() - make_interval(hours => $2::int) where id = $1", [x!.id, 3 - i]);
    const ac = new AbortController();
    vi.spyOn(seams, 'discoverProducts').mockImplementation(async () => {
      ac.abort();
      return null;
    });
    await ingestJobs['catalog.saved_search']!({}, ac.signal);
    const rows = await query<{ id: string; due: boolean; ran: boolean }>('select id, next_run_at <= now() as due, last_run_at is not null as ran from saved_searches where id = any($1::uuid[])', [[a.id, b.id, c.id]]);
    expect(rows.every((r) => r.due && !r.ran)).toBe(true);
  });

  it('L2-2: max_cents applies inside search, so a cheap match ranked past the first 50 is still found', async () => {
    const o = await user();
    for (let i = 0; i < 55; i++) await prod(`Capzor aaa ${String(i).padStart(2, '0')}`, 9000);
    const cheap = await prod('Capzor zzz', 1000);
    const s = await saved(o.id, 'capzor', { maxCents: 5000 });
    const upsert = vi.spyOn(seams, 'upsertWatch');
    expect(await runSavedSearch(s)).toEqual({ newMatches: 1 });
    expect(upsert).toHaveBeenCalledWith(o.id, cheap.id, 5000, s.id, expect.anything());
  });

  it('L2-3: trackUrl reports created from the DB: true once per user, false when already tracking', async () => {
    const a = await user();
    const b = await user();
    const url = `https://l2track${++n}.example/product/1`;
    expect((await trackUrl(url, a.id)).created).toBe(true);
    expect((await trackUrl(url, a.id)).created).toBe(false);
    expect((await trackUrl(url, b.id)).created).toBe(true);
  });

  it('L2-3: discovery releases the slot for a URL the owner already tracks', async () => {
    const o = await user();
    const url = `https://l2known${++n}.example/product/1`;
    await trackUrl(url, o.id);
    vi.spyOn(seams, 'discoverProducts').mockResolvedValue({ urls: [url] });
    fakeChecks();
    const s = await saved(o.id, 'nomatchl2knownzzz', { ai: true });
    await runSavedSearch(s);
    const [row] = await query<{ discovered_count: number }>('select discovered_count from saved_searches where id = $1', [s.id]);
    expect(row!.discovered_count).toBe(0);
  });
});
