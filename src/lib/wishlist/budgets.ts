import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { int, nullable, obj } from '@/lib/http/validate';
import type { GroupBudget } from '@/lib/types';
import { isFkViolation, notFound } from './common';

const CENTS = nullable(int({ min: 0, max: 1_000_000_000 }));
export const putBudgetBody = obj({ minCents: CENTS, maxCents: CENTS });

type Row = { group_id: string; min_cents: number | null; max_cents: number | null };
const toBudget = (r: Row): GroupBudget => ({ groupId: r.group_id, minCents: r.min_cents, maxCents: r.max_cents });

/** The caller's own budgets (private: keyed by user, never read for anyone else). */
export async function myBudgets(userId: string): Promise<GroupBudget[]> {
  return (await query<Row>('select group_id, min_cents, max_cents from group_budgets where user_id = $1 order by group_id', [userId])).map(toBudget);
}

/** Sets (or clears, both null) the caller's budget for a group they're in; 404 otherwise. */
export async function putBudget(userId: string, groupId: string, b: { minCents: number | null; maxCents: number | null }): Promise<GroupBudget> {
  if (b.minCents !== null && b.maxCents !== null && b.minCents > b.maxCents) throw new HttpError('bad_request', 400, 'minCents: must not exceed maxCents');
  if (b.minCents === null && b.maxCents === null) {
    const [m] = await query('select 1 from group_members where group_id = $1 and user_id = $2', [groupId, userId]);
    if (!m) throw notFound();
    await query('delete from group_budgets where user_id = $1 and group_id = $2', [userId, groupId]);
    return { groupId, minCents: null, maxCents: null };
  }
  try {
    const [r] = await query<Row>(
      `insert into group_budgets (user_id, group_id, min_cents, max_cents) values ($1, $2, $3, $4)
       on conflict (user_id, group_id) do update set min_cents = excluded.min_cents, max_cents = excluded.max_cents
       returning group_id, min_cents, max_cents`,
      [userId, groupId, b.minCents, b.maxCents],
    );
    return toBudget(r!);
  } catch (err) {
    if (isFkViolation(err)) throw notFound(); // not a member
    throw err;
  }
}
