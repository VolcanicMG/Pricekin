import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import type { PriceChange } from '@/lib/types';
import type { Extracted } from './adapters/types';
import { checkListing, recheckListing } from './check';
import { ingestDeps } from './deps';
import { SafeFetchError } from '@/lib/net/safeFetch';
import { UNSUPPORTED_AFTER } from './caps';
import { BlockedError, GoneError, PageTooLargeError, RobotCheckError } from './errors';

afterAll(() => pool.end());
const real = ingestDeps.extract;
beforeEach(() => {
  ingestDeps.extract = real;
});

const ex = (o: Partial<Extracted> = {}): Extracted => ({
  title: 'Real Title', brand: 'Acme', category: null, gtin: null, model: null, externalId: null,
  priceCents: 1000, listPriceCents: null, inStock: true, imageUrl: null, unitQty: null, unitKind: null, ...o,
});
const sig = new AbortController().signal;
let n = 0;
async function listing(retailer = 'shop.test', o: { status?: string; fail?: number; ext?: string | null } = {}) {
  const [p] = await query<{ id: string }>("insert into products (title) values ('placeholder') returning id");
  const [l] = await query<{ id: string }>(
    "insert into listings (product_id, retailer, url, status, fail_count, external_id) values ($1, $2, $3, $4, $5, $6) returning id",
    [p!.id, retailer, `https://${retailer}/c${++n}-${Math.random()}`, o.status ?? 'ok', o.fail ?? 0, o.ext ?? null],
  );
  return { id: l!.id, productId: p!.id };
}
const row = async (id: string) => (await query<{ status: string; fail_count: number; next_check_at: Date; product_id: string }>('select status, fail_count, next_check_at, product_id from listings where id = $1', [id]))[0]!;

describe('checkListing', () => {
  it('records a price point, notifies on first/changed price or stock only, schedules ~6h', async () => {
    const l = await listing();
    const seen: PriceChange[] = [];
    const notify = async (e: PriceChange) => void seen.push(e);
    ingestDeps.extract = async () => ex();
    await checkListing(l.id, sig, { notify });
    await new Promise((r) => setTimeout(r, 5));
    await checkListing(l.id, sig, { notify }); // unchanged
    await new Promise((r) => setTimeout(r, 5));
    ingestDeps.extract = async () => ex({ priceCents: 800 });
    await checkListing(l.id, sig, { notify });
    await new Promise((r) => setTimeout(r, 5));
    ingestDeps.extract = async () => ex({ priceCents: 800, inStock: false });
    await checkListing(l.id, sig, { notify });
    expect(seen.map((e) => [e.previousCents, e.cents, e.inStock])).toEqual([[null, 1000, true], [1000, 800, true], [800, 800, false]]);
    expect(await query('select 1 from price_points where listing_id = $1', [l.id])).toHaveLength(4);
    const r = await row(l.id);
    const h = (r.next_check_at.getTime() - Date.now()) / 3600_000;
    expect(h).toBeGreaterThan(4.5);
    expect(h).toBeLessThan(7.3);
  });

  it('v0.20: records why a check failed (fail_reason) and clears it on success', async () => {
    const l = await listing();
    const reason = async () => (await query<{ fail_reason: string | null }>('select fail_reason from listings where id = $1', [l.id]))[0]!.fail_reason;
    const cases: [Error, string][] = [
      [new BlockedError('403 from shop.test/x'), 'blocked'],
      [new BlockedError('robots.txt disallows shop.test'), 'robots'],
      [new Error('no schema.org Product found'), 'no_product'],
      [new SafeFetchError('network', 'request failed (ECONNRESET): https://shop.test/x'), 'network'],
      [new Error('HTTP 500 from shop.test/x'), 'http'],
    ];
    for (const [err, want] of cases) {
      await query("update listings set status = 'error', fail_count = 0 where id = $1", [l.id]);
      ingestDeps.extract = async () => { throw err; };
      await checkListing(l.id, sig);
      expect(await reason()).toBe(want);
    }
    ingestDeps.extract = async () => ex();
    await checkListing(l.id, sig);
    expect(await reason()).toBeNull();
  });

  it('a throwing notify does not fail the check', async () => {
    const l = await listing();
    ingestDeps.extract = async () => ex();
    await checkListing(l.id, sig, { notify: async () => { throw new Error('alerts down'); } });
    expect((await row(l.id)).status).toBe('ok');
  });

  it('backs off errors, blocks after 3 consecutive 403/429, marks 404/410 gone', async () => {
    const e = await listing();
    ingestDeps.extract = async () => { throw new Error('timeout'); };
    await checkListing(e.id, sig);
    let r = await row(e.id);
    expect(r).toMatchObject({ status: 'error', fail_count: 1 });
    expect(r.next_check_at.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);

    const b = await listing();
    ingestDeps.extract = async () => { throw new BlockedError(); };
    for (let i = 0; i < 3; i++) await checkListing(b.id, sig);
    r = await row(b.id);
    expect(r.status).toBe('blocked');
    expect(r.fail_count).toBe(3);
    await checkListing(b.id, sig); // blocked listings are left alone
    expect((await row(b.id)).fail_count).toBe(3);

    const g = await listing();
    ingestDeps.extract = async () => { throw new GoneError(); };
    await checkListing(g.id, sig);
    expect((await row(g.id)).status).toBe('gone');
  });

  it('recovers from error and resets fail_count', async () => {
    const l = await listing('shop.test', { status: 'error', fail: 2 });
    ingestDeps.extract = async () => ex();
    await checkListing(l.id, sig);
    expect(await row(l.id)).toMatchObject({ status: 'ok', fail_count: 0 });
  });

  it('rethrows when aborted and leaves the listing untouched', async () => {
    const l = await listing();
    const ac = new AbortController();
    ingestDeps.extract = async () => { ac.abort(); throw new Error('aborted'); };
    await expect(checkListing(l.id, ac.signal)).rejects.toThrow();
    expect(await row(l.id)).toMatchObject({ status: 'ok', fail_count: 0 });
  });

  it('first success on a placeholder enriches it in place (untrusted GTIN is not stored)', async () => {
    const a = await listing();
    ingestDeps.extract = async () => ex({ title: 'Enriched', gtin: `9${String(++n).padStart(12, '0')}`, externalId: `EXT-${n}` });
    await checkListing(a.id, sig);
    const [p] = await query<{ title: string; gtin: string | null }>('select title, gtin from products where id = $1', [a.productId]);
    expect(p).toEqual({ title: 'Enriched', gtin: null });
  });

  it('a trusted GTIN merges the placeholder into the match (merged_into, never deleted, wishlist rows untouched)', async () => {
    const gtin = `8${String(++n).padStart(12, '0')}`;
    const [real] = await query<{ id: string }>("insert into products (title, gtin) values ('Real', $1) returning id", [gtin]);
    const b = await listing();
    const [u] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', 'member') returning id", [`w${n}@t`]);
    await query('insert into watches (user_id, product_id) values ($1, $2)', [u!.id, b.productId]);
    const [item] = await query<{ id: string }>("insert into items (owner_id, product_id, title) values ($1, $2, 'i') returning id", [u!.id, b.productId]);
    await query('insert into user_store_links (user_id, product_id, listing_id) values ($1, $2, $3)', [u!.id, b.productId, b.id]);
    await query(`insert into app_settings (key, value) values ('trusted_retailers', '["shop.test"]') on conflict (key) do update set value = excluded.value`);
    ingestDeps.extract = async () => ex({ gtin, externalId: `EB-${n}` });
    try {
      await checkListing(b.id, sig);
    } finally {
      await query("delete from app_settings where key = 'trusted_retailers'");
    }
    expect((await row(b.id)).product_id).toBe(real!.id);
    const [old] = await query<{ merged_into: string }>('select merged_into from products where id = $1', [b.productId]);
    expect(old!.merged_into).toBe(real!.id);
    expect((await query<{ product_id: string }>('select product_id from watches where user_id = $1', [u!.id]))[0]!.product_id).toBe(b.productId);
    expect((await query<{ product_id: string }>('select product_id from items where id = $1', [item!.id]))[0]!.product_id).toBe(b.productId);
    // v0.30: "another store" links follow the merge
    expect(await query('select product_id from user_store_links where user_id = $1', [u!.id])).toEqual([{ product_id: real!.id }]);
  });

  it('L2-G (R-5): one price change per merge target carries productIds for every merged placeholder', async () => {
    const gtin = `4${String(++n).padStart(12, '0')}`;
    const [real] = await query<{ id: string }>("insert into products (title, gtin) values ('Real', $1) returning id", [gtin]);
    const b = await listing();
    await query(`insert into app_settings (key, value) values ('trusted_retailers', '["shop.test"]') on conflict (key) do update set value = excluded.value`);
    const seen: PriceChange[] = [];
    try {
      ingestDeps.extract = async () => ex({ gtin, externalId: `R5-${n}` });
      await checkListing(b.id, sig, { notify: async (e) => void seen.push(e) });
    } finally {
      await query("delete from app_settings where key = 'trusted_retailers'");
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.productId).toBe(real!.id);
    expect([...seen[0]!.productIds].sort()).toEqual([real!.id, b.productId].sort());
  });

  it('C1-3: an attacker page claiming a popular GTIN gets its own product', async () => {
    const gtin = `7${String(++n).padStart(12, '0')}`;
    const [real] = await query<{ id: string }>("insert into products (title, gtin) values ('Popular', $1) returning id", [gtin]);
    const atk = await listing('evil.test');
    ingestDeps.extract = async () => ex({ title: 'Popular (cheap!)', gtin, externalId: `ATK-${n}`, priceCents: 1 });
    await checkListing(atk.id, sig);
    const r = await row(atk.id);
    expect(r.product_id).not.toBe(real!.id);
    expect(r.product_id).toBe(atk.productId);
    expect(await query('select 1 from listings where product_id = $1', [real!.id])).toHaveLength(0);
    expect((await query<{ gtin: string | null }>('select gtin from products where id = $1', [atk.productId]))[0]!.gtin).toBeNull();
  });

  it('C1-3: an admin-allowlisted retailer (trusted_retailers) may merge by GTIN', async () => {
    const gtin = `6${String(++n).padStart(12, '0')}`;
    const [real] = await query<{ id: string }>("insert into products (title, gtin) values ('Popular', $1) returning id", [gtin]);
    await query(`insert into app_settings (key, value) values ('trusted_retailers', '["good.test"]') on conflict (key) do update set value = excluded.value`);
    try {
      const ok = await listing('good.test');
      ingestDeps.extract = async () => ex({ gtin, externalId: `OK-${n}` });
      await checkListing(ok.id, sig);
      expect((await row(ok.id)).product_id).toBe(real!.id);
    } finally {
      await query("delete from app_settings where key = 'trusted_retailers'");
    }
  });

  it('C1-3: same-retailer external_id still matches without any GTIN trust', async () => {
    const a = await listing('same.test');
    const ext = `SAME-${++n}`;
    ingestDeps.extract = async () => ex({ externalId: ext });
    await checkListing(a.id, sig);
    const b = await listing('same.test');
    await checkListing(b.id, sig);
    expect((await row(b.id)).product_id).toBe((await row(a.id)).product_id);
  });

  it('R1: a page that redirected to an affiliate-tagged URL or onto a shortener/redirector is gone, not kept', async () => {
    for (const finalUrl of ['https://www.amazon.com/dp/B000?tag=evil-20', 'https://shop.test/p?irclickid=abc', 'https://bit.ly/x', 'https://go.skimresources.com/?id=1']) {
      const l = await listing('shop.test');
      ingestDeps.extract = async () => ex({ finalUrl });
      await checkListing(l.id, sig);
      expect((await row(l.id)).status, finalUrl).toBe('gone');
      expect(await query('select 1 from price_points where listing_id = $1', [l.id])).toHaveLength(0);
    }
  });

  it('R1 (lenient): store-domain moves and utm-only redirects stay ok', async () => {
    for (const [retailer, finalUrl] of [
      ['acme.myshopify.com', 'https://acme.example/products/x'], // myshopify → the store's own domain
      ['shop.example.com', 'https://shop.example.ca/p/x'], // country domain
      ['shop.test', 'https://www.shop.test/p/x?utm_source=feed&utm_medium=x'], // utm only
    ] as const) {
      const l = await listing(retailer);
      ingestDeps.extract = async () => ex({ finalUrl });
      await checkListing(l.id, sig);
      expect((await row(l.id)).status, finalUrl).toBe('ok');
    }
  });

  it('audit: an insert the DB refuses goes through the failure backoff instead of escaping', async () => {
    const l = await listing();
    ingestDeps.extract = async () => ex({ priceCents: 3_000_000_000 }); // int overflow
    await checkListing(l.id, sig);
    const r = await row(l.id);
    expect(r).toMatchObject({ status: 'error', fail_count: 1 });
    expect(r.next_check_at.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
  });

  it('the worker maps platform UnsafeTargetError to a terminal gone status', async () => {
    const l = await listing();
    ingestDeps.extract = async () => {
      throw Object.assign(new Error('blocked address'), { name: 'UnsafeTargetError' });
    };
    await checkListing(l.id, sig);
    expect((await row(l.id)).status).toBe('gone');
    // a neutral reason, not "redirects" (review L10)
    expect((await query<{ fail_reason: string }>('select fail_reason from listings where id = $1', [l.id]))[0]!.fail_reason).toBe('network');
  });

  it('queues one image download for a product without an image', async () => {
    await query('delete from jobs');
    const l = await listing();
    ingestDeps.extract = async () => ex({ imageUrl: 'https://cdn.test/a.jpg' });
    await checkListing(l.id, sig);
    await checkListing(l.id, sig);
    const jobs = await query<{ payload: { url: string } }>("select payload from jobs where kind = 'catalog.image'");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload.url).toBe('https://cdn.test/a.jpg');
  });

  it('C2-5: a listing of an existing product (or a merge) never queues an image for it', async () => {
    await query('delete from jobs');
    const gtin = `5${String(++n).padStart(12, '0')}`;
    const [real] = await query<{ id: string }>("insert into products (title, gtin) values ('Owner product', $1) returning id", [gtin]);
    const l = await listing();
    await query(`insert into app_settings (key, value) values ('trusted_retailers', '["shop.test"]') on conflict (key) do update set value = excluded.value`);
    ingestDeps.extract = async () => ex({ gtin, externalId: `IMG-${n}`, imageUrl: 'https://evil.test/x.jpg' });
    try {
      await checkListing(l.id, sig);
      expect((await row(l.id)).product_id).toBe(real!.id);
      await checkListing(l.id, sig);
    } finally {
      await query("delete from app_settings where key = 'trusted_retailers'");
    }
    expect(await query("select 1 from jobs where kind = 'catalog.image'")).toHaveLength(0);
  });
});

describe('v0.18 unsupported', () => {
  const never = async (id: string) => (await query<{ never: boolean }>("select next_check_at = 'infinity' as never from listings where id = $1", [id]))[0]!.never;
  const reasonOf = async (id: string) => (await query<{ fail_reason: string | null }>('select fail_reason from listings where id = $1', [id]))[0]!.fail_reason;
  it('v0.22: an Amazon page we don\'t read (other store, not /dp/) is never fetched: straight to unsupported, no schedule', async () => {
    for (const url of ['https://www.amazon.co.jp/x/dp/B0FLYDJHB4?psc=1', 'https://www.amazon.com/s?k=ray-ban']) {
      const [p] = await query<{ id: string }>("insert into products (title) values ('amz') returning id");
      const [l] = await query<{ id: string }>(
        "insert into listings (product_id, retailer, url, status, fail_count) values ($1, $2, $3, 'error', 1) returning id",
        [p!.id, new URL(url).hostname.replace(/^www\./, ''), url],
      );
      let fetched = 0;
      ingestDeps.extract = async () => { fetched++; return ex(); };
      await checkListing(l!.id, sig);
      expect(fetched).toBe(0);
      expect([(await row(l!.id)).status, await never(l!.id), await reasonOf(l!.id)]).toEqual(['unsupported', true, 'amazon']);
    }
  });

  it('v0.22: an Amazon /dp/ listing is read: enriches its ASIN-keyed placeholder , then every 12 h at most', async () => {
    const [p] = await query<{ id: string }>("insert into products (title) values ('B0AMZ00001') returning id");
    const [l] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, status, external_id) values ($1, 'amazon.com', 'https://www.amazon.com/Ray-Ban/dp/B0AMZ00001', 'ok', 'B0AMZ00001') returning id`,
      [p!.id],
    );
    const seen: URL[] = [];
    ingestDeps.extract = async (u) => { seen.push(u); return ex({ title: 'Ray-Ban Meta Wayfarer', externalId: 'B0AMZ00001', priceCents: 15900, imageUrl: 'https://m.media-amazon.com/images/I/x.jpg' }); };
    await checkListing(l!.id, sig);
    expect(seen.map(String)).toEqual(['https://www.amazon.com/Ray-Ban/dp/B0AMZ00001']);
    const r = await row(l!.id);
    expect(r.status).toBe('ok');
    const h = (r.next_check_at.getTime() - Date.now()) / 3600_000;
    expect(h).toBeGreaterThanOrEqual(11.99);
    expect(h).toBeLessThan(14.5);
    expect((await query<{ title: string }>('select title from products where id = $1', [p!.id]))[0]!.title).toBe('Ray-Ban Meta Wayfarer');
    expect(await query("select 1 from jobs where kind = 'catalog.image' and payload->>'productId' = $1", [p!.id])).toHaveLength(1);

    // a failure never brings it back sooner than 12 h
    ingestDeps.extract = async () => { throw new SafeFetchError('network', 'request failed (ECONNRESET)'); };
    await checkListing(l!.id, sig);
    const e = await row(l!.id);
    expect(e.status).toBe('error');
    expect((e.next_check_at.getTime() - Date.now()) / 3600_000).toBeGreaterThanOrEqual(11.99);
  });

  it('review: Check again refuses an Amazon page checked in the last 12 h; an older one gets its one more check', async () => {
    const [p] = await query<{ id: string }>("insert into products (title) values ('amz') returning id");
    const [l] = await query<{ id: string }>(
      `insert into listings (product_id, retailer, url, status, external_id, last_checked_at, next_check_at)
       values ($1, 'amazon.com', 'https://www.amazon.com/dp/B0AMZ00003', 'unsupported', 'B0AMZ00003', now() - interval '2 hours', 'infinity') returning id`,
      [p!.id],
    );
    const [admin] = await query<{ id: string }>("insert into users (email, display_name, password_hash, status, role) values ($1, 'A', 'x', 'active', 'admin') returning id", [`amz-admin-${Date.now()}@test`]);
    await expect(recheckListing(l!.id, { userId: admin!.id, role: 'admin' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/12 hours/) });
    await query("update listings set last_checked_at = now() - interval '13 hours' where id = $1", [l!.id]);
    await recheckListing(l!.id, { userId: admin!.id, role: 'admin' });
    expect((await row(l!.id)).status).toBe('error');
  });

  it('review: an Amazon store that prices in another currency is never fetched (parked like any unread Amazon page)', async () => {
    const [p] = await query<{ id: string }>("insert into products (title) values ('amz') returning id");
    const [l] = await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, status) values ($1, 'amazon.co.uk', 'https://www.amazon.co.uk/dp/B0AMZ00004', 'ok') returning id",
      [p!.id],
    );
    let fetched = 0;
    ingestDeps.extract = async () => { fetched++; return ex(); };
    await checkListing(l!.id, sig);
    expect(fetched).toBe(0);
    expect([(await row(l!.id)).status, await reasonOf(l!.id)]).toEqual(['unsupported', 'amazon']);
  });

  it('v0.22: an Amazon robot check parks the listing blocked at once (never retried around)', async () => {
    const [p] = await query<{ id: string }>("insert into products (title) values ('amz') returning id");
    const [l] = await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, status, external_id) values ($1, 'amazon.com', 'https://www.amazon.com/dp/B0AMZ00002', 'ok', 'B0AMZ00002') returning id",
      [p!.id],
    );
    ingestDeps.extract = async () => { throw new RobotCheckError(); };
    await checkListing(l!.id, sig);
    expect([(await row(l!.id)).status, (await row(l!.id)).fail_count, await never(l!.id), await reasonOf(l!.id)]).toEqual(['blocked', 1, true, 'blocked']);
    // this marker would make interactive Amazon checks in later files wait 12 h (shared test DB)
    await query('delete from listings where id = $1', [l!.id]);
  });

  it('a product page body over MAX_HTML_BYTES goes unsupported after UNSUPPORTED_AFTER checks, not endless retries', async () => {
    const l = await listing();
    ingestDeps.extract = async () => { throw new PageTooLargeError(); };
    for (let i = 1; i < UNSUPPORTED_AFTER; i++) {
      await checkListing(l.id, sig);
      expect((await row(l.id)).status).toBe('error');
    }
    await checkListing(l.id, sig);
    const r = await row(l.id);
    expect([r.status, r.fail_count, await never(l.id)]).toEqual(['unsupported', UNSUPPORTED_AFTER, true]);
    await checkListing(l.id, sig); // left alone from now on
    expect((await row(l.id)).fail_count).toBe(UNSUPPORTED_AFTER);
  });

  it('a page with no readable product (maybe a bot wall) never parks: error, backing off to at most a day', async () => {
    const l = await listing();
    ingestDeps.extract = async () => { throw new Error('no schema.org Product found'); };
    for (let i = 0; i < 12; i++) await checkListing(l.id, sig);
    const r = await row(l.id);
    expect([r.status, r.fail_count]).toEqual(['error', 12]);
    const h = (r.next_check_at.getTime() - Date.now()) / 3600_000;
    expect(h).toBeGreaterThan(18);
    expect(h).toBeLessThan(29); // 24 h cap ±20 % jitter
  });

  it('Check again: trackers or admins only (404 otherwise), one shot, never for an Amazon page we don\'t read', async () => {
    const mk = async (role: 'admin' | 'member') => (await query<{ id: string }>(
      "insert into users (email, display_name, password_hash, status, role) values ($1, 'T', 'x', 'active', $2) returning id", [`rc${++n}-${Date.now()}@test`, role],
    ))[0]!.id;
    const tracker = await mk('member');
    const other = await mk('member');
    const admin = await mk('admin');
    const l = await listing();
    await query("update listings set status = 'unsupported', fail_count = $2, too_large_count = $2, next_check_at = 'infinity' where id = $1", [l.id, UNSUPPORTED_AFTER]);
    await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l.id, tracker]);
    await expect(recheckListing(l.id, { userId: other, role: 'member' })).rejects.toMatchObject({ code: 'not_found' });
    await recheckListing(l.id, { userId: tracker, role: 'member' });
    expect(await row(l.id)).toMatchObject({ status: 'error', fail_count: 0 });
    expect((await row(l.id)).next_check_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    await expect(recheckListing(l.id, { userId: tracker, role: 'member' })).rejects.toMatchObject({ code: 'conflict' });
    // the head-start is only for too-large: one transient 403 after a recheck doesn't park it as blocked
    ingestDeps.extract = async () => { throw new BlockedError('403 from shop.test/x'); };
    await checkListing(l.id, sig);
    expect((await row(l.id)).status).toBe('error');
    // one shot: another too-large page parks it straight away
    ingestDeps.extract = async () => { throw new PageTooLargeError(); };
    await checkListing(l.id, sig);
    expect((await row(l.id)).status).toBe('unsupported');
    await recheckListing(l.id, { userId: admin, role: 'admin' }); // admins need no tracker
    ingestDeps.extract = async () => ex();
    await checkListing(l.id, sig);
    expect(await row(l.id)).toMatchObject({ status: 'ok', fail_count: 0 });

    const [p] = await query<{ id: string }>("insert into products (title) values ('amz') returning id");
    const [a] = await query<{ id: string }>(
      "insert into listings (product_id, retailer, url, status, next_check_at) values ($1, 'amazon.co.jp', $2, 'unsupported', 'infinity') returning id",
      [p!.id, `https://www.amazon.co.jp/dp/B0RC${String(n).padStart(6, '0')}`],
    );
    await expect(recheckListing(a!.id, { userId: admin, role: 'admin' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('a too_large from anything but the page itself (robots.txt, Shopify sub-fetch) never parks', async () => {
    const l = await listing();
    ingestDeps.extract = async () => { throw new SafeFetchError('too_large', 'body exceeds 524288 bytes'); };
    for (let i = 0; i < UNSUPPORTED_AFTER + 1; i++) await checkListing(l.id, sig);
    expect((await row(l.id)).status).toBe('error');
  });

  it('other failures keep backing off as error', async () => {
    const l = await listing();
    ingestDeps.extract = async () => { throw new Error('HTTP 500 from shop.test/x'); };
    for (let i = 0; i < UNSUPPORTED_AFTER + 1; i++) await checkListing(l.id, sig);
    expect((await row(l.id)).status).toBe('error');
  });
});
