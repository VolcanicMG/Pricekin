import 'server-only';
import { PRICEABLE, getDealStatsBatch } from '@/lib/deals/stats';
import { visibleListing } from '@/lib/deals/visibility';
import { query } from '@/lib/db';
import type { ParsedQuery, Search, Verdict } from '@/lib/types';
import { rewriteQuery } from './ai';
import { CATEGORY_KEYWORDS, type Category } from './categories';
import { T } from '@/lib/deals/score';
import { parseQuery } from './parse';
import { expandTerms } from './synonyms';

const VERDICT_RANK: Record<Verdict, number> = { buy: 3, fair: 2, unknown: 1, wait: 0 };
const FUZZY_MIN = 0.4;

type Row = { id: string; title: string; image_id: string | null; ft: boolean; syn: boolean; wsim: number; score: number; bucket: number };

const likeEsc = (s: string): string => s.replace(/[\\%_]/g, '\\$&');

/**
 * Search (frozen `Search`). `ai` tries platform's rewriter and falls back to the rule parser on null.
 * Matching: full text (`websearch_to_tsquery` on products.search) OR synonym variant OR pg_trgm
 * `word_similarity` (typos/partials), AND category and price filters on the current best price.
 * Ranking: text relevance (quarter-point buckets), then deal verdict (R1: no paid ranking). All values are SQL params (S3).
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

  const text = parsed.terms.join(' ');
  const variant = expandTerms(parsed.terms);
  const cat = parsed.category;
  const catKeywords = cat ? (CATEGORY_KEYWORDS[cat as Category] ?? [cat]) : null;
  const catPatterns = catKeywords ? [cat!, ...catKeywords].map((k) => `%${likeEsc(k)}%`) : null;
  const specNums = [...new Set(Object.values(parsed.specs).map((v) => /^\d+(\.\d+)?/.exec(v)?.[0]).filter((n): n is string => !!n))];
  const specPatterns = specNums.length ? specNums.map((n) => `%${n}%`) : null;

  if (!text && !catPatterns && parsed.minCents === undefined && parsed.maxCents === undefined) return { parsed, usedAi, results: [] };

  // ponytail: word_similarity runs as a seq scan (no GIN `<%` index); fine at self-host scale, add a threshold GUC + index if slow.
  const rows = await query<Row>(
    `with q as (select websearch_to_tsquery('english', $1::text) as q1, websearch_to_tsquery('english', $2::text) as q2),
     cand as (
       select p.id, p.title, p.image_id,
              p.search @@ q.q1 as ft, p.search @@ q.q2 as syn,
              case when $1::text = '' then 0 else word_similarity($1::text, p.title) end as wsim,
              (case when $1::text = '' then 0 else ts_rank_cd(p.search, q.q1 || q.q2, 32) end)
                + (case when $6::text[] is not null and (p.title ilike any($6) or coalesce(p.model, '') ilike any($6)) then 0.5 else 0 end) as rank
         from products p, q
        where p.merged_into is null
          and ($1::text = '' or p.search @@ q.q1 or p.search @@ q.q2 or word_similarity($1::text, p.title) >= $8)
          and ($3::text[] is null or p.category ilike any($3) or p.title ilike any($3))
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
      order by bucket desc, score desc, c.title, c.id
      limit $7`,
    [text, variant?.text ?? '', catPatterns, parsed.minCents ?? null, parsed.maxCents ?? null, specPatterns, lim * 2, FUZZY_MIN, userId, T.staleErrorDays],
  );

  const swaps = variant?.swaps.map(([a, b]) => `${a}→${b}`).join(', ');
  const reasonOf = (r: Row): string => {
    const base = !text ? null : r.ft ? 'fulltext' : r.syn ? `synonym ${swaps}` : 'fuzzy';
    return [base, cat ? `category ${cat}` : null].filter(Boolean).join(' + ') || 'filters';
  };

  const deals = await getDealStatsBatch(rows.map((r) => r.id), userId);
  const withDeals = rows.map((r, i) => ({ r, i, deal: deals.get(r.id)! }));
  // R1: relevance bucket, then verdict, then SQL order; over-fetched 2x so the cut to `limit` happens after verdict ordering.
  withDeals.sort((a, b) => b.r.bucket - a.r.bucket || VERDICT_RANK[b.deal.verdict] - VERDICT_RANK[a.deal.verdict] || a.i - b.i);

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
