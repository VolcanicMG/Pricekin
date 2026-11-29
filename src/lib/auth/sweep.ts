import 'server-only';
import { query } from '@/lib/db';
import type { JobHandler } from '@/lib/types';

/**
 * `platform.sweep` (hourly): drops login_throttle rows idle >24 h, dead sessions, and pending signups
 * older than 7 days (they can no longer be approved).
 * @returns Rows removed per table.
 */
export async function sweepPlatform(): Promise<{ throttle: number; sessions: number; pending: number }> {
  const throttle = (await query("delete from login_throttle where updated_at < now() - interval '24 hours' returning key")).length;
  const sessions = (
    await query("delete from sessions where expires_at < now() or last_seen_at < now() - interval '7 days' returning id")
  ).length;
  const pending = (await query("delete from users where status = 'pending' and created_at < now() - interval '7 days' returning id")).length;
  return { throttle, sessions, pending };
}

/** Job handler wrapper for `platform.sweep`; the payload is ignored. */
export const sweepJob: JobHandler = async () => {
  await sweepPlatform();
};
