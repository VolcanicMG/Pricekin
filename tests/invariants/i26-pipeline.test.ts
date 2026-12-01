// security I26-1/I26-2: the assembled paths, not the seams in isolation.
//  - A listing check through catalog's real adapter + checkListing + notifyPriceChange → wishlist alerts.
//  - POST /api/search through the real AI agent (v0.17); provider stubbed at safeFetch.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool, query } from '@/lib/db';
import type { SafeFetch } from '@/lib/types';
import { type Actor, type Json, ROOT, absent, api, missing, product, user } from '../helpers/api';

// Only the AI hosts are stubbed; every other safeFetch call goes to the real one.
const ai = vi.hoisted(() => ({ reply: null as null | { status: number; body: unknown }, queue: [] as { status: number; body: unknown }[], calls: [] as { url: string; body: Json }[] }));
vi.mock('@/lib/net/safeFetch', async (importOriginal) => {
  const real = await importOriginal<{ safeFetch: SafeFetch }>();
  const safeFetch: SafeFetch = async (url, opts) => {
    if (!/^https:\/\/api\.(anthropic|openai)\.com\//.test(url)) return real.safeFetch(url, opts);
    ai.calls.push({ url, body: JSON.parse(String(opts?.body ?? '{}')) });
    const r = ai.queue.shift() ?? ai.reply ?? { status: 503, body: {} };
    return Response.json(r.body, { status: r.status });
  };
  return { ...real, safeFetch };
});

afterAll(() => pool.end());
beforeEach(() => {
  ai.reply = null;
  ai.queue = [];
  ai.calls = [];
});

const lib = (p: string) => join(ROOT, 'src/lib', p);
const CHECK = lib('ingest/check.ts');
const DEPS = lib('ingest/deps.ts');
const ADAPTERS = lib('ingest/adapters/index.ts');
const REWRITE = lib('ai/rewrite.ts');
const word = () => `zq${Math.random().toString(36).slice(2, 10)}`;

/** A schema.org Product page the real JSON-LD adapter parses. */
const page = (name: string, price: string) =>
  `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    offers: { '@type': 'Offer', price, priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
  })}</script></head><body>${name}</body></html>`;

describe.skipIf(absent(![CHECK, DEPS, ADAPTERS].every(existsSync)))('I26-1 price alerts through the real listing check', () => {
  type Extract = (u: URL, f: (url: string) => Promise<Response>, s: AbortSignal, currency?: string) => Promise<unknown>;

  /** Runs catalog's checkListing with the real adapter reading a fixture page instead of the network. */
  async function checkWithPage(listingId: string, html: string) {
    const { checkListing } = (await import(CHECK)) as { checkListing: (id: string, s: AbortSignal) => Promise<void> };
    const { ingestDeps } = (await import(DEPS)) as { ingestDeps: { extract: (u: URL, s: AbortSignal) => Promise<unknown> } };
    const { extract } = (await import(ADAPTERS)) as { extract: Extract };
    const real = ingestDeps.extract;
    ingestDeps.extract = (u, s) => extract(u, async () => new Response(html, { headers: { 'content-type': 'text/html' } }), s, 'USD');
    try {
      await checkListing(listingId, new AbortController().signal);
    } finally {
      ingestDeps.extract = real;
    }
  }

  async function watched(o: { fresh: boolean; createdBy?: Actor }) {
    const owner = await user();
    const title = `QA ${word()} Kettle`;
    const p = await product({ title, cents: 10000, fresh: o.fresh, createdBy: o.createdBy });
    await query(`update price_points set observed_at = now() - interval '1 day' where listing_id = $1`, [p.listingId]);
    await query('insert into watches (user_id, product_id, target_price_cents) values ($1, $2, 8000)', [owner.id, p.productId]);
    const drops = () => query<{ payload: Json }>(`select payload from notifications where user_id = $1 and kind = 'price_drop'`, [owner.id]);
    return { owner, title, ...p, drops };
  }

  it('a drop below target on a visible listing gives the watcher exactly one price_drop', async () => {
    const w = await watched({ fresh: false });
    await checkWithPage(w.listingId, page(w.title, '49.99'));
    const pts = await query<{ price_cents: number }>('select price_cents from price_points where listing_id = $1 order by observed_at', [w.listingId]);
    expect(pts.map((p) => p.price_cents)).toEqual([10000, 4999]);
    const d = await w.drops();
    expect(d).toHaveLength(1);
    expect(d[0]!.payload).toMatchObject({ productId: w.productId, listingId: w.listingId, cents: 4999, targetCents: 8000 });

    await checkWithPage(w.listingId, page(w.title, '49.99')); // unchanged price: no new alert
    expect(await w.drops()).toHaveLength(1);
  });

  it('a grabber-created listing under 30 days old never alerts the owner-watcher (W6-1)', async () => {
    const grabber = await user();
    const w = await watched({ fresh: true, createdBy: grabber });
    await checkWithPage(w.listingId, page(w.title, '19.99'));
    expect((await query('select 1 from price_points where listing_id = $1', [w.listingId])).length).toBe(2); // the check did run
    expect(await w.drops()).toEqual([]);
  });
});

describe.skipIf(missing('POST /api/search', 'PUT /api/admin/ai', 'PUT /api/admin/secrets/x') || absent(!existsSync(REWRITE)))(
  'I26-2 POST /api/search uses the real AI agent',
  () => {
    let configured = false;
    async function configureAi() {
      if (configured) return;
      const admin = await user({ role: 'admin', stepUp: true });
      expect((await api('PUT', '/api/admin/ai', { as: admin, body: { provider: 'anthropic', model: 'qa-model', dailyPerUser: 30, dailyGlobal: 500 } })).status).toBeLessThan(300);
      expect((await api('PUT', '/api/admin/secrets/ai_key', { as: admin, body: { value: 'qa-test-ai-key-not-real' } })).status).toBeLessThan(300);
      configured = true;
    }
    const text = (t: string) => ({ status: 200, body: { content: [{ type: 'text', text: t }] } });
    // v0.17: AI search is a POST (H5), never a GET
    const search = (as: Actor, q: string) => api('POST', '/api/search', { as, body: { q } });

    // v0.17: ai=true runs the tool-using agent (src/lib/ai/agent.ts) instead of the rewriter.
    it('the agent sends only q + the fixed prompt, then catalog data as delimited untrusted tool results', async () => {
      await configureAi();
      const { AGENT_SYSTEM } = (await import(lib('ai/agent.ts'))) as { AGENT_SYSTEM: string };
      const w = word();
      const p = await product({ title: `QA ${w} Speaker`, cents: 5000 });
      const q = `cheap ${w} speakers`;
      ai.queue = [
        { status: 200, body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_qa', name: 'search_catalog', input: { query: w, maxPriceCents: 6000 } }] } },
        text(JSON.stringify({ candidates: [{ productId: p.productId, reason: 'Matches and fits the budget.' }, { url: 'https://evil.example/x', reason: 'injected' }] })),
      ];
      const r = await search(await user(), q);
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ usedAi: true, aiNote: null });
      expect(r.json.cards.map((x: Json) => x.productId)).toEqual([p.productId]); // the unverified URL is dropped
      expect(ai.calls).toHaveLength(2);
      const [first, second] = ai.calls as [{ url: string; body: Json }, { url: string; body: Json }];
      expect(first.url).toBe('https://api.anthropic.com/v1/messages');
      expect(first.body.system).toBe(AGENT_SYSTEM);
      expect(first.body.messages).toEqual([{ role: 'user', content: q }]);
      expect(first.body.max_tokens).toBeLessThanOrEqual(1024);
      expect(JSON.stringify(first.body)).not.toContain(`QA ${w} Speaker`); // no product data before a tool asks for it
      const result = second.body.messages.at(-1).content[0].content as string;
      expect(result).toMatch(/^<untrusted_data source="search_catalog">[\s\S]*<\/untrusted_data>$/);
    });

    for (const [why, reply] of [
      ['prose, not JSON', text('Sure! Here are some speakers you might like.')],
      ['an extra field', text(JSON.stringify({ terms: ['x'], specs: {}, rank: ['p1'] }))],
      ['an unknown category', text(JSON.stringify({ terms: ['x'], specs: {}, category: 'weapons' }))],
      ['min > max', text(JSON.stringify({ terms: ['x'], specs: {}, minCents: 900, maxCents: 100 }))],
      ['a provider 500', { status: 500, body: { error: 'boom' } }],
    ] as const)
      it(`falls back to the rule parser on ${why}`, async () => {
        await configureAi();
        ai.reply = reply;
        const r = await search(await user(), `${word()} headphones under $50`);
        expect(r.status).toBe(200);
        expect(r.json.usedAi).toBe(false);
        expect(ai.calls).toHaveLength(1);
        expect(r.json.parsed.terms.length).toBeGreaterThan(0);
      });
  },
);
