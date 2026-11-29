import 'server-only';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { audit } from '@/lib/audit/audit';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';

// H3b: hard lock per (account, IP prefix) after 5 fails: 15 min, doubling, cap 24 h.
// Account-wide failures only add delay (cap 30 s), never a hard lock.
const THRESHOLD = 5;
const MAX_DELAY_MS = 30_000;

/**
 * Throttle subject: the user id, or a stand-in for an unknown email so unknown and known
 * accounts lock (and time) the same way.
 */
export const throttleSubject = (userId: string | null, email: string): string =>
  userId ?? `?${createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32)}`;

/** Account-wide delay for `fails` failures: 0 below the threshold, then 1 s doubling, cap 30 s. */
export const accountDelayMs = (fails: number): number =>
  fails < THRESHOLD ? 0 : Math.min(MAX_DELAY_MS, 1000 * 2 ** Math.min(fails - THRESHOLD, 5));

const keys = (subject: string, ipPrefix: string) => [`ai:${subject}|${ipPrefix}`, `a:${subject}`] as const;

/**
 * Runs BEFORE any hashing (H3): throws 423 `locked` if (subject, ipPrefix) is hard-locked, otherwise
 * sleeps the account-wide delay.
 */
export async function enforceThrottle(subject: string, ipPrefix: string): Promise<void> {
  const [hard, acct] = keys(subject, ipPrefix);
  const rows = await query<{ key: string; fails: number; wait: number | null }>(
    `select key, fails, ceil(extract(epoch from locked_until - now()))::int as wait
       from login_throttle where key = any($1)`,
    [[hard, acct]],
  );
  const lock = rows.find((r) => r.key === hard);
  if (lock?.wait && lock.wait > 0) {
    throw new HttpError('locked', 423, 'too many failed attempts, try again later', { 'Retry-After': String(lock.wait) });
  }
  const delay = accountDelayMs(rows.find((r) => r.key === acct)?.fails ?? 0);
  if (delay) await sleep(delay);
}

/**
 * Counts one failed password / TOTP / step-up attempt (H3b); audits the hard lock when it engages.
 * @param ctx.userId Known account id for the audit target (null for unknown emails).
 */
export async function recordFailure(subject: string, ipPrefix: string, ctx: { userId: string | null }): Promise<void> {
  const [hard, acct] = keys(subject, ipPrefix);
  await tx(async (c) => {
    const [r] = await query<{ fails: number; locked_until: Date | null }>(
      `insert into login_throttle (key, fails, updated_at) values ($1, 1, now())
       on conflict (key) do update set fails = login_throttle.fails + 1, updated_at = now(),
         locked_until = case when login_throttle.fails + 1 >= ${THRESHOLD}
           then now() + least(interval '24 hours', interval '15 minutes' * power(2, least(login_throttle.fails + 1 - ${THRESHOLD}, 7)))
           else null end
       returning fails, locked_until`,
      [hard],
      c,
    );
    await query(
      `insert into login_throttle (key, fails, updated_at) values ($1, 1, now())
       on conflict (key) do update set fails = login_throttle.fails + 1, updated_at = now()`,
      [acct],
      c,
    );
    if (r?.locked_until) {
      await audit({ action: 'auth.lockout', actorId: null, ipPrefix, target: ctx.userId, meta: { fails: r.fails, until: r.locked_until.toISOString() } }, c);
    }
  });
}

/** Clears (subject, ipPrefix) and the account-wide counter after a success. */
export async function clearFailures(subject: string, ipPrefix: string): Promise<void> {
  await query('delete from login_throttle where key = any($1)', [keys(subject, ipPrefix)]);
}

/**
 * Removes every lock and delay for a user (scripts/unlock.ts).
 * @returns Rows removed.
 */
export async function unlockUser(userId: string): Promise<number> {
  const rows = await query(`delete from login_throttle where key = $1 or key like $2 returning key`, [`a:${userId}`, `ai:${userId}|%`]);
  return rows.length;
}
