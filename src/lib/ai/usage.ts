import 'server-only';
import { query, tx } from '@/lib/db';
import type { AiConfig } from '@/lib/types';

/**
 * Counts one AI call BEFORE it is made (V8-4) in `ai_usage` (UTC day), always, so usage is visible.
 * Optional admin limits (v0.17): 0 = unlimited (the default), so with no limit set this never refuses.
 * With a per-user limit, rejections count too, but the row stops at limit+1 so one user's retries can't burn the global one.
 * ponytail: global total is a sum under one advisory lock; add an ai_usage_daily row if AI traffic grows.
 * @returns true if the call may proceed.
 */
export async function takeAiCall(userId: string, cfg: Pick<AiConfig, 'dailyPerUser' | 'dailyGlobal'>): Promise<boolean> {
  return tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:ai_usage'))", [], c);
    const [u] = await query<{ calls: number }>(
      `insert into ai_usage (user_id, day, calls) values ($1, (now() at time zone 'utc')::date, 1)
       on conflict (user_id, day) do update set calls = case when $2::int = 0 then ai_usage.calls + 1 else least(ai_usage.calls + 1, $2::int + 1) end
       returning calls`,
      [userId, cfg.dailyPerUser],
      c,
    );
    const [g] = await query<{ total: number }>("select coalesce(sum(calls), 0)::int as total from ai_usage where day = (now() at time zone 'utc')::date", [], c);
    return (cfg.dailyPerUser === 0 || u!.calls <= cfg.dailyPerUser) && (cfg.dailyGlobal === 0 || g!.total <= cfg.dailyGlobal);
  });
}
