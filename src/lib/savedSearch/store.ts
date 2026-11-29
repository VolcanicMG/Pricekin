import 'server-only';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { SavedSearch } from '@/lib/types';

/** Per-user cap on saved searches (v0.8). */
export const MAX_SAVED_PER_USER = 20;

type Row = { id: string; q: string; max_cents: number | null; ai_discovery: boolean; last_run_at: Date | null; next_run_at: Date; created_at: Date; match_count: number };

const dto = (r: Row): SavedSearch => ({
  id: r.id, q: r.q, maxCents: r.max_cents, aiDiscovery: r.ai_discovery,
  lastRunAt: r.last_run_at?.toISOString() ?? null, nextRunAt: r.next_run_at.toISOString(), createdAt: r.created_at.toISOString(), matchCount: r.match_count,
});

const SELECT = `select s.id, s.q, s.max_cents, s.ai_discovery, s.last_run_at, s.next_run_at, s.created_at,
  (select count(*)::int from saved_search_hits h where h.saved_search_id = s.id) as match_count
  from saved_searches s`;

/** The caller's saved searches, oldest first, with match counts. */
export async function listSaved(userId: string): Promise<SavedSearch[]> {
  return (await query<Row>(`${SELECT} where s.user_id = $1 order by s.created_at, s.id`, [userId])).map(dto);
}

/** One saved search owned by `userId`; 404 for anyone else's or unknown ids. */
export async function getSaved(userId: string, id: string): Promise<SavedSearch> {
  const [r] = await query<Row>(`${SELECT} where s.user_id = $1 and s.id = $2`, [userId, id]);
  if (!r) throw new HttpError('not_found');
  return dto(r);
}

/** Creates a saved search due immediately. Throws 409 `conflict` past the per-user cap. */
export async function createSaved(userId: string, i: { q: string; maxCents?: number | null; aiDiscovery?: boolean }): Promise<SavedSearch> {
  const id = await tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended('saved:' || $1::text, 0))", [userId]);
    const { rows: [c] } = await db.query<{ n: number }>('select count(*)::int as n from saved_searches where user_id = $1', [userId]);
    if (c!.n >= MAX_SAVED_PER_USER) throw new HttpError('conflict', 409, `at most ${MAX_SAVED_PER_USER} saved searches`);
    const { rows: [r] } = await db.query<{ id: string }>(
      'insert into saved_searches (user_id, q, max_cents, ai_discovery) values ($1, $2, $3, $4) returning id',
      [userId, i.q, i.maxCents ?? null, i.aiDiscovery ?? false],
    );
    return r!.id;
  });
  return getSaved(userId, id);
}

/** Updates the given fields (`maxCents: null` clears the cap). 404 unless owned. */
export async function updateSaved(userId: string, id: string, i: { q?: string; maxCents?: number | null; aiDiscovery?: boolean }): Promise<SavedSearch> {
  const rows = await query(
    `update saved_searches set q = coalesce($3, q), max_cents = case when $4::boolean then $5::int else max_cents end, ai_discovery = coalesce($6, ai_discovery)
      where user_id = $1 and id = $2 returning id`,
    [userId, id, i.q ?? null, i.maxCents !== undefined, i.maxCents ?? null, i.aiDiscovery ?? null],
  );
  if (!rows.length) throw new HttpError('not_found');
  return getSaved(userId, id);
}

/** Deletes a saved search (hits cascade; watches keep their product, source id set null). 404 unless owned. */
export async function deleteSaved(userId: string, id: string): Promise<void> {
  const rows = await query('delete from saved_searches where user_id = $1 and id = $2 returning id', [userId, id]);
  if (!rows.length) throw new HttpError('not_found');
}
