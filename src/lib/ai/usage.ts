import 'server-only';
import { query, tx } from '@/lib/db';
import type { AiConfig } from '@/lib/types';

/**
 * Counts one AI call BEFORE it is made (V8-4): per-user and global daily caps in `ai_usage` (UTC day).
 * Rejections count too, but a user's row stops at cap+1 so one user's retries can't burn the global cap.
 * ponytail: global total is a sum under one advisory lock; add an ai_usage_daily row if AI traffic grows.
 * @returns true if the call may proceed.
 */
export async function takeAiCall(userId: string, cfg: Pick<AiConfig, 'dailyPerUser' | 'dailyGlobal'>): Promise<boolean> {
  return tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:ai_usage'))", [], c);
    const [u] = await query<{ calls: number }>(
      `insert into ai_usage (user_id, day, calls) values ($1, (now() at time zone 'utc')::date, 1)
       on conflict (user_id, day) do update set calls = least(ai_usage.calls + 1, $2::int + 1)
       returning calls`,
      [userId, cfg.dailyPerUser],
      c,
    );
    const [g] = await query<{ total: number }>("select coalesce(sum(calls), 0)::int as total from ai_usage where day = (now() at time zone 'utc')::date", [], c);
    return u!.calls <= cfg.dailyPerUser && g!.total <= cfg.dailyGlobal;
  });
}
