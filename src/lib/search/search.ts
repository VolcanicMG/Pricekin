import 'server-only';
import { PRICEABLE, getDealStatsBatch } from '@/lib/deals/stats';
import { visibleListing } from '@/lib/deals/visibility';
import { query } from '@/lib/db';
import type { ParsedQuery, Search, Verdict } from '@/lib/types';
import { rewriteQuery } from './ai';
import { CATEGORY_KEYWORDS, type Category } from './categories';
import { T } from '@/lib/deals/score';
import { parseQuery, singular, specPatterns } from './parse';
import { expandTerms, synonymsOf } from './synonyms';

const VERDICT_RANK: Record<Verdict, number> = { buy: 3, fair: 2, unknown: 1, wait: 0 };
const FUZZY_MIN = 0.4;

type Row = { id: string; title: string; image_id: string | null; ft: boolean; syn: boolean; wsim: number; score: number; bucket: number };

const likeEsc = (s: string): string => s.replace(/[\\%_]/g, '\\$&');
const reEsc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// websearch_to_tsquery OR-query: any term may match (ranking rewards more).
const anyOf = (words: string[]): string => words.map((w) => w.replace(/["-]/g, ' ').trim()).filter(Boolean).join(' or ');

/**
 * Search (frozen `Search`). `ai` tries platform's rewriter and falls back to the rule parser on null.
 * Filters: category (word match on category/title), price on the current best price, and hard specs
 * (size, storage, ram, refresh, resolution, panel, brand) as `~*` patterns on title/brand/model.
 * When there are terms, at least one must hit (full text, synonym, pg_trgm fuzzy or substring); the rest
 * only rank. Ranking: share of terms hit (plural/synonym aware),
 * ts_rank, fuzzy similarity and soft-spec hits (colour, connectivity) in quarter-point buckets, then deal
 * verdict (R1); `specs.sort = 'cheapest'` orders by price instead. All values are SQL params (S3).
 */
export const search: Search = (q, userId) => searchWith(q, userId, {});

/** Internal `search` with extra caps (saved searches pass their `maxCents`; the lower of it and the parsed cap wins). */
export async function searchWith(
  { q, ai, limit }: Parameters<Search>[0],
  userId: string,
  opts: { maxCents?: number | null },
): Promise<Awaited<ReturnType<Search>>> {
  const lim = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50);
  const aiParsed = ai ? await rewriteQuery(q, userId) : null;
  const parsed: ParsedQuery = { ...(aiParsed ?? parseQuery(q)) };
  if (opts.maxCents != null) parsed.maxCents = Math.min(parsed.maxCents ?? opts.maxCents, opts.maxCents);
  const usedAi = aiParsed !== null;

  const terms = parsed.terms.slice(0, 10);
  const text = terms.join(' ');
  const variant = expandTerms(terms);
  const cat = parsed.category;
  const catRe = cat ? `\\m(${[cat, ...(CATEGORY_KEYWORDS[cat as Category] ?? [])].map(reEsc).join('|')})` : null;
  const spec = specPatterns(parsed.specs);
  const cheapest = parsed.specs.sort === 'cheapest';
  // Each term (singular stem plus its synonyms) is one group; hits = distinct groups found in the product text.
  const pats: string[] = [];
  const groups: number[] = [];
  terms.forEach((t, i) => {
    for (const w of new Set([singular(t), ...synonymsOf(t)])) {
      pats.push(`%${likeEsc(w)}%`);
      groups.push(i);
    }
  });
  const termsRequired = terms.length > 0;

  if (!text && !catRe && !spec.hard.length && parsed.minCents === undefined && parsed.maxCents === undefined) return { parsed, usedAi, results: [] };

  // ponytail: per-row regex/ILIKE/word_similarity is a seq scan; fine at self-host scale, add trigram `<%` + an index if slow.
  const rows = await query<Row>(
    `with q as (select websearch_to_tsquery('english', $1::text) as q1, websearch_to_tsquery('english', $2::text) as q2),
     cand as (
       select p.id, p.title, p.image_id,
              p.search @@ q.q1 as ft, p.search @@ q.q2 as syn,
              case when $14::text = '' then 0 else word_similarity($14::text, p.title) end as wsim,
              (case when $1::text = '' then 0 else ts_rank_cd(p.search, q.q1 || q.q2, 32) end)
                + (case when $15::int > 0 then (select count(distinct t.g) from unnest($12::text[], $13::int[]) t(pat, g) where h.hay ilike t.pat)::float / $15 else 0 end)
                + 0.25 * (select count(*) from unnest($6::text[]) r where h.hay ~* r) as rank
         from products p cross join q
         cross join lateral (select p.title || ' ' || coalesce(p.brand, '') || ' ' || coalesce(p.model, '') as hay) h
        where p.merged_into is null
          and (not $16::boolean or p.search @@ q.q1 or p.search @@ q.q2 or word_similarity($14::text, p.title) >= $8
               or exists (select 1 from unnest($12::text[]) pat where h.hay ilike pat))
          and ($3::text is null or coalesce(p.category, '') ~* $3 or p.title ~* $3)
          and not exists (select 1 from unnest($11::text[]) r where h.hay !~* r)
          and exists (select 1 from listings l where l.product_id = p.id and ${visibleListing('$9')})
     ),
     latest as (
       select distinct on (l.id) l.product_id, pp.price_cents, pp.in_stock
         from listings l join price_points pp on pp.listing_id = l.id
        where ${PRICEABLE('$10')} and ${visibleListing('$9')} and l.product_id in (select id from cand)
        order by l.id, pp.observed_at desc
     ),
     best as (
       select distinct on (product_id) product_id, price_cents from latest order by product_id, in_stock desc, price_cents
     )
     select c.id, c.title, c.image_id, c.ft, c.syn, c.wsim, c.rank + c.wsim as score, round((c.rank + c.wsim) * 4)::int as bucket
       from cand c left join best b on b.product_id = c.id
      where ($4::int is null or b.price_cents >= $4) and ($5::int is null or b.price_cents <= $5)
      order by case when $17::boolean then b.price_cents end asc nulls last, bucket desc, score desc, c.title, c.id
      limit $7`,
    [anyOf(terms), anyOf(terms.flatMap(synonymsOf)), catRe, parsed.minCents ?? null, parsed.maxCents ?? null, spec.soft, lim * 2, FUZZY_MIN, userId,
      T.staleErrorDays, spec.hard, pats, groups, text, terms.length, termsRequired, cheapest],
  );

  const swaps = variant?.swaps.map(([a, b]) => `${a}→${b}`).join(', ');
  const reasonOf = (r: Row): string => {
    const fuzzy = text && !r.ft && !r.syn && r.wsim >= FUZZY_MIN ? 'fuzzy' : null;
    const parts = [text && r.ft ? 'fulltext' : null, text && r.syn ? `synonym ${swaps}` : null, fuzzy, cat ? `category ${cat}` : null, ...spec.labels];
    return parts.filter(Boolean).join(' + ') || 'filters';
  };

  const deals = await getDealStatsBatch(rows.map((r) => r.id), userId);
  const withDeals = rows.map((r, i) => ({ r, i, deal: deals.get(r.id)! }));
  // R1: relevance bucket, then verdict, then SQL order; over-fetched 2x so the cut to `limit` happens after verdict ordering.
  // "cheapest" keeps the SQL price order.
  if (!cheapest) withDeals.sort((a, b) => b.r.bucket - a.r.bucket || VERDICT_RANK[b.deal.verdict] - VERDICT_RANK[a.deal.verdict] || a.i - b.i);

  return {
    parsed,
    usedAi,
    results: withDeals.slice(0, lim).map(({ r, deal }) => ({
      productId: r.id,
      title: r.title,
      ...(r.image_id ? { imageId: r.image_id } : {}),
      best: deal.current,
      verdict: deal.verdict,
      matchReason: reasonOf(r),
    })),
  };
}

/** True when at least one product is searchable for this viewer (A7: through a listing visible to them). */
export async function hasSearchableProducts(userId: string): Promise<boolean> {
  const [r] = await query<{ ok: boolean }>(
    `select exists (select 1 from products p where p.merged_into is null
       and exists (select 1 from listings l where l.product_id = p.id and ${visibleListing('$1')})) as ok`,
    [userId],
  );
  return !!r?.ok;
}
