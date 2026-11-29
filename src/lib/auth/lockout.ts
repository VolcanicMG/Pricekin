import 'server-only';
import { createHash } from 'node:crypto';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';

// H3b: hard lock per (account, IP prefix) after 5 attempts: 15 min, doubling, cap 24 h.
// Account-wide: after 5, each attempt must wait 1 s doubling (cap 30 s) since the last one; early 429, never a lock.
const THRESHOLD = 5;
const MAX_DELAY_S = 30;
// SQL for the account-wide wait after `f` prior attempts (f >= THRESHOLD).
const delaySql = (f: string) => `make_interval(secs => least(${MAX_DELAY_S}, power(2, least(${f} - ${THRESHOLD}, 5))))`;

/**
 * Throttle subject: the user id, or a stand-in for an unknown email so unknown and known
 * accounts lock (and time) the same way.
 */
export const throttleSubject = (userId: string | null, email: string): string =>
  userId ?? `?${createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32)}`;

/** Account-wide wait after `fails` attempts: 0 below the threshold, then 1 s doubling, cap 30 s. */
export const accountDelayMs = (fails: number): number =>
  fails < THRESHOLD ? 0 : Math.min(MAX_DELAY_S * 1000, 1000 * 2 ** Math.min(fails - THRESHOLD, 5));

const keys = (subject: string, ipPrefix: string) => [`ai:${subject}|${ipPrefix}`, `a:${subject}`] as const;

/**
 * Reserves one password / TOTP / step-up attempt BEFORE any hashing (H3/H3b, P8-1). In one transaction:
 * the (account, IP prefix) counter is incremented unless hard-locked (→ 423 `locked`; the 5th reservation
 * sets the lock), then the account-wide counter unless it is inside its delay window (→ 429 `rate_limited`).
 * A rejected attempt counts nothing and never reaches scrypt. Every reservation is a failure until
 * `clearFailures` runs on success. The hard lock is audited with the IP prefix. A prefix in
 * `known_prefixes` for this account skips the account-wide window (P11-1); the hard lock still applies.
 * @param ctx.userId Known account id for the audit target (null for unknown emails).
 */
export async function reserveAttempt(subject: string, ipPrefix: string, ctx: { userId: string | null }): Promise<void> {
  const [hard, acct] = keys(subject, ipPrefix);
  const waitOf = async (key: string, until: string, c: Db) => {
    const [r] = await query<{ wait: number }>(`select ceil(extract(epoch from ${until} - now()))::int as wait from login_throttle where key = $1`, [key], c);
    return String(Math.max(1, r?.wait ?? 1));
  };
  await tx(async (c) => {
    const [h] = await query<{ fails: number; locked_until: Date | null }>(
      `insert into login_throttle (key, fails, updated_at) values ($1, 1, now())
       on conflict (key) do update set fails = login_throttle.fails + 1, updated_at = now(),
         locked_until = case when login_throttle.fails + 1 >= ${THRESHOLD}
           then now() + least(interval '24 hours', interval '15 minutes' * power(2, least(login_throttle.fails + 1 - ${THRESHOLD}, 7)))
           else null end
         where login_throttle.locked_until is null or login_throttle.locked_until <= now()
       returning fails, locked_until`,
      [hard],
      c,
    );
    if (!h) {
      throw new HttpError('locked', 423, 'too many failed attempts, try again later', { 'Retry-After': await waitOf(hard, 'locked_until', c) });
    }
    // P11-1: a prefix this account logged in from (last 90 d) skips the account-wide window, so the owner still gets in.
    const known =
      ctx.userId !== null &&
      (await query(`select 1 from known_prefixes where user_id = $1 and ip_prefix = $2 and last_ok_at > now() - interval '90 days'`, [ctx.userId, ipPrefix], c))
        .length > 0;
    const [a] = known ? [{}] : await query(
      `insert into login_throttle (key, fails, updated_at) values ($1, 1, now())
       on conflict (key) do update set fails = login_throttle.fails + 1, updated_at = now()
         where login_throttle.fails < ${THRESHOLD} or now() >= login_throttle.updated_at + ${delaySql('login_throttle.fails')}
       returning fails`,
      [acct],
      c,
    );
    if (!a) {
      throw new HttpError('rate_limited', 429, 'too many attempts, slow down', {
        'Retry-After': await waitOf(acct, `updated_at + ${delaySql('fails')}`, c),
      });
    }
    if (h.locked_until) {
      await audit({ action: 'auth.lockout', actorId: null, ipPrefix, target: ctx.userId, meta: { fails: h.fails, until: h.locked_until.toISOString() } }, c);
    }
  });
}

/** Clears (subject, ipPrefix) and the account-wide counter after a success (same lock order as reserve). */
export async function clearFailures(subject: string, ipPrefix: string): Promise<void> {
  const [hard, acct] = keys(subject, ipPrefix);
  await tx(async (c) => {
    await query('delete from login_throttle where key = $1', [hard], c);
    await query('delete from login_throttle where key = $1', [acct], c);
  });
}

/** Records a successful login from `ipPrefix` (P11-1), inside the login transaction. */
export async function rememberPrefix(userId: string, ipPrefix: string, db: Db): Promise<void> {
  await query(
    `insert into known_prefixes (user_id, ip_prefix) values ($1, $2)
     on conflict (user_id, ip_prefix) do update set last_ok_at = now()`,
    [userId, ipPrefix.slice(0, 64)],
    db,
  );
}

/**
 * Removes every lock and delay for a user (scripts/unlock.ts).
 * @returns Rows removed.
 */
export async function unlockUser(userId: string): Promise<number> {
  const rows = await query(`delete from login_throttle where key = $1 or key like $2 returning key`, [`a:${userId}`, `ai:${userId}|%`]);
  return rows.length;
}
