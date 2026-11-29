import 'server-only';
import { query } from '@/lib/db';
import type { JobHandler } from '@/lib/types';

/**
 * `platform.sweep` (hourly): drops login_throttle rows idle >24 h, dead sessions, pending signups
 * older than 7 days (they can no longer be approved) and known_prefixes unused for 90 days.
 * @returns Rows removed per table.
 */
export async function sweepPlatform(): Promise<{ throttle: number; sessions: number; pending: number; prefixes: number }> {
  const throttle = (await query("delete from login_throttle where updated_at < now() - interval '24 hours' returning key")).length;
  const sessions = (
    await query("delete from sessions where expires_at < now() or last_seen_at < now() - interval '7 days' returning id")
  ).length;
  const pending = (await query("delete from users where status = 'pending' and created_at < now() - interval '7 days' returning id")).length;
  const prefixes = (await query("delete from known_prefixes where last_ok_at < now() - interval '90 days' returning user_id")).length;
  return { throttle, sessions, pending, prefixes };
}

/** Job handler wrapper for `platform.sweep`; the payload is ignored. */
export const sweepJob: JobHandler = async () => {
  await sweepPlatform();
};
