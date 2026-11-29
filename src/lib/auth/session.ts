import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { query } from '@/lib/db';
import type { RequireSession, Session } from '@/lib/types';

/** H4 session cookie (`__Host-` forces Secure, Path=/, no Domain). */
export const SESSION_COOKIE = '__Host-pk_session';
const ABSOLUTE_MS = 30 * 24 * 3600 * 1000;

/** sha256 of a raw session token; only the hash is ever stored. */
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

type Row = { user_id: string; role: Session['role']; totp_pending: boolean; totp_enabled: boolean; step_up_at: Date | null };

/**
 * Looks up a session by token, re-checking user `status='active'`, `password_changed_at < created_at`
 * and expiry (H4). Day-0: idle timeout and `last_seen_at` refresh are platform's.
 */
async function lookup(token: string | undefined): Promise<Session | null> {
  if (!token || token.length > 128) return null;
  const [row] = await query<Row>(
    `select s.user_id, u.role, s.totp_pending, u.totp_enabled, s.step_up_at
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()
        and u.status = 'active' and u.password_changed_at < s.created_at`,
    [hashToken(token)],
  );
  return row
    ? { userId: row.user_id, role: row.role, totpPending: row.totp_pending, totpEnabled: row.totp_enabled, stepUpAt: row.step_up_at }
    : null;
}

/** Reads the cookie from a route-handler request (H1 `route()` uses this). */
export async function getSession(req: Request): Promise<Session | null> {
  const raw = req.headers.get('cookie') ?? '';
  const token = raw.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  return lookup(token);
}

/**
 * Server-component guard (H1: page auth lives in server layouts). Signed out → `/login`;
 * `totpPending` → `/setup/totp` unless `allowTotpPending`; `admin` pages 404 non-admins and send
 * admins without TOTP to `/account/totp`.
 */
export const requireSession: RequireSession = async (opts = {}) => {
  const session = await lookup((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect('/login');
  if (session.totpPending && !opts.allowTotpPending) redirect('/setup/totp');
  if (opts.admin) {
    if (session.role !== 'admin') notFound();
    if (!session.totpEnabled && !opts.allowTotpPending) redirect('/account/totp');
  }
  return session;
};

/**
 * Creates a session row. Minimal day-0 body (also used by tests); platform adds rotation, ip/ua.
 * @returns The raw token (goes only into the cookie) and its hash.
 */
export async function createSession(userId: string, opts: { totpPending?: boolean } = {}): Promise<{ token: string; tokenHash: Buffer }> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  await query(`insert into sessions (token_hash, user_id, expires_at, totp_pending) values ($1, $2, $3, $4)`, [
    tokenHash,
    userId,
    new Date(Date.now() + ABSOLUTE_MS),
    opts.totpPending ?? false,
  ]);
  return { token, tokenHash };
}

/** Deletes one session by token hash. */
export async function destroySession(tokenHash: Buffer): Promise<void> {
  await query('delete from sessions where token_hash = $1', [tokenHash]);
}
