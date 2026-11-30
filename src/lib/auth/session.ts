import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { totpPolicyCovers } from '@/lib/admin/settings';
import { query, type Db } from '@/lib/db';
import type { MySession, RequireSession, Session } from '@/lib/types';

/** H4 session cookie (`__Host-` forces Secure, Path=/, no Domain). */
export const SESSION_COOKIE = '__Host-pk_session';
const ABSOLUTE_S = 30 * 24 * 3600;
const UA_MAX = 512;

/** sha256 of a raw session token; only the hash is ever stored. */
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

type Row = { user_id: string; role: Session['role']; totp_enabled: boolean; totp_policy: unknown; step_up_at: Date | null; stale: boolean };

/**
 * Looks up a session by token, re-checking user `status='active'`, `password_changed_at < created_at`,
 * absolute expiry and the 7-day idle limit (H4). `last_seen_at` is written at most once per 5 min.
 * `totpPending` (enrollment only) is derived per request from the v0.13 TOTP policy, so a policy change
 * applies to live sessions at once; the `sessions.totp_pending` column is no longer read.
 */
async function lookup(token: string | undefined): Promise<Session | null> {
  if (!token || token.length > 128) return null;
  const hash = hashToken(token);
  const [row] = await query<Row>(
    `select s.user_id, u.role, u.totp_enabled, s.step_up_at,
            (select value from app_settings where key = 'totp_policy') as totp_policy,
            s.last_seen_at < now() - interval '5 minutes' as stale
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - interval '7 days'
        and u.status = 'active' and u.password_changed_at < s.created_at`,
    [hash],
  );
  if (!row) return null;
  if (row.stale) {
    await query(`update sessions set last_seen_at = now() where token_hash = $1 and last_seen_at < now() - interval '5 minutes'`, [hash]);
  }
  const totpPending = !row.totp_enabled && totpPolicyCovers(row.totp_policy, row.role);
  return { userId: row.user_id, role: row.role, totpPending, totpEnabled: row.totp_enabled, stepUpAt: row.step_up_at };
}

/** The raw session token from a request's Cookie header, if any. */
export function sessionToken(req: Request): string | undefined {
  const raw = req.headers.get('cookie') ?? '';
  return raw.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
}

/** Reads the cookie from a route-handler request (H1 `route()` uses this). */
export async function getSession(req: Request): Promise<Session | null> {
  return lookup(sessionToken(req));
}

/**
 * Server-component guard (H1: page auth lives in server layouts). Signed out → `/login`; `admin` pages
 * 404 non-admins; `totpPending` (the TOTP policy covers an unenrolled user) → `/account/totp` unless `allowTotpPending`.
 */
export const requireSession: RequireSession = async (opts = {}) => {
  const session = await lookup((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect('/login');
  if (opts.admin && session.role !== 'admin') notFound();
  if (session.totpPending && !opts.allowTotpPending) redirect('/account/totp');
  return session;
};

/** Device metadata stored with a session (H4). */
export type SessionMeta = { ipPrefix?: string | null; ua?: string | null };

/**
 * Creates a session row (30-day absolute lifetime).
 * @param db Client to run on (e.g. inside setup's transaction); defaults to the pool.
 * @returns The raw token (goes only into the cookie), its hash and the Set-Cookie value.
 */
export async function createSession(userId: string, opts: SessionMeta = {}, db?: Db): Promise<{ token: string; tokenHash: Buffer; cookie: string }> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  await query(
    `insert into sessions (token_hash, user_id, expires_at, ip_prefix, ua)
     values ($1, $2, clock_timestamp() + make_interval(secs => $3), $4, $5)`,
    [tokenHash, userId, ABSOLUTE_S, opts.ipPrefix ?? null, opts.ua?.slice(0, UA_MAX) ?? null],
    db,
  );
  return { token, tokenHash, cookie: sessionCookie(token) };
}

/** `Set-Cookie` value for a session token (H4 flags). */
export const sessionCookie = (token: string): string =>
  `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${ABSOLUTE_S}`;

/** `Set-Cookie` value that clears the session cookie. */
export const clearSessionCookie = (): string => `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

/**
 * JSON response that also sets a cookie (route handlers return it; `route()` keeps `Set-Cookie`).
 * @param body JSON body, or null for 204.
 */
export function withCookie(body: unknown, cookie: string, status = 200): Response {
  const headers = { 'Set-Cookie': cookie };
  return body === null ? new Response(null, { status: 204, headers }) : Response.json(body, { status, headers });
}

/**
 * Rotation (H4): replaces the request's session (if any) with a fresh one for `userId`.
 * Used on login and privilege change.
 */
export async function rotateSession(req: Request, userId: string, opts: SessionMeta = {}, db?: Db) {
  const old = sessionToken(req);
  if (old) await query('delete from sessions where token_hash = $1', [hashToken(old)], db);
  return createSession(userId, { ...opts, ua: opts.ua ?? req.headers.get('user-agent') }, db);
}

/** Deletes one session by token hash. */
export async function destroySession(tokenHash: Buffer): Promise<void> {
  await query('delete from sessions where token_hash = $1', [tokenHash]);
}

/** Revokes every session of a user (password/TOTP change, suspend, deletion). */
export async function revokeAllSessions(userId: string, db?: Db): Promise<void> {
  await query('delete from sessions where user_id = $1', [userId], db);
}

/** A user's live sessions, newest activity first; `current` marks the caller's. */
export async function listSessions(userId: string, currentHash: Buffer | null): Promise<MySession[]> {
  const rows = await query<{ id: string; token_hash: Buffer; created_at: Date; last_seen_at: Date; expires_at: Date; ip_prefix: string | null; ua: string | null }>(
    `select id, token_hash, created_at, last_seen_at, expires_at, ip_prefix, ua from sessions
      where user_id = $1 and expires_at > now() and last_seen_at > now() - interval '7 days'
      order by last_seen_at desc, id`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    current: currentHash !== null && r.token_hash.equals(currentHash),
    createdAt: r.created_at.toISOString(),
    lastSeenAt: r.last_seen_at.toISOString(),
    expiresAt: r.expires_at.toISOString(),
    ipPrefix: r.ip_prefix,
    ua: r.ua,
  }));
}

/** Revokes one of the user's own sessions by its public id; false if no such session. */
export async function revokeSessionById(userId: string, id: string): Promise<boolean> {
  return (await query('delete from sessions where id = $1 and user_id = $2 returning id', [id, userId])).length > 0;
}
