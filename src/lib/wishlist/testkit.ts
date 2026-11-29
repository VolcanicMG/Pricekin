// Test-only helpers for wishlist route tests (imported by *.test.ts only).
import { randomUUID } from 'node:crypto';
import { createSession } from '@/lib/auth/session';
import { query } from '@/lib/db';
import { jobs } from './jobs';

export type TestUser = { id: string; name: string; cookie: string };

/** Inserts an active member with a session. */
export async function user(name = 'User'): Promise<TestUser> {
  const [u] = await query<{ id: string }>(
    `insert into users (email, display_name, password_hash, status) values ($1, $2, 'x', 'active') returning id`,
    [`${randomUUID()}@test`, name],
  );
  const { token } = await createSession(u!.id);
  return { id: u!.id, name, cookie: `__Host-pk_session=${token}` };
}

type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string | string[]>> }) => Promise<Response>;

/**
 * Calls a route handler like Next would, with CSRF headers set.
 * @returns status, raw body text (for byte-identity checks) and parsed JSON.
 */
export async function call(
  handler: Handler,
  as: TestUser | null,
  o: { method?: string; path?: string; body?: unknown; params?: Record<string, string> } = {},
): Promise<{ status: number; text: string; json: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any -- test JSON
  const method = o.method ?? (o.body === undefined ? 'GET' : 'POST');
  const req = new Request(`https://pricekin.test${o.path ?? '/api/x'}`, {
    method,
    headers: { origin: process.env.APP_ORIGIN!, 'x-pricekin': '1', ...(as ? { cookie: as.cookie } : {}) },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const res = await handler(req, { params: Promise.resolve(o.params ?? {}) });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
}

/** Runs every queued job of `kind` through `handler` and deletes it (what the worker would do). */
export async function drainJobs(kind: string, handler: (payload: unknown, signal: AbortSignal) => Promise<void>): Promise<number> {
  const rows = await query<{ id: string; payload: unknown }>('delete from jobs where kind = $1 returning id, payload', [kind]);
  for (const r of rows) await handler(r.payload, new AbortController().signal);
  return rows.length;
}

/**
 * Runs every queued wishlist job (any `run_at`) like the worker would. Skips `wishlist.track_item`
 * (calls catalog's trackUrl, shimmed here) and pushes (no subscriptions in these tests).
 */
export async function drainWishlistJobs(): Promise<void> {
  for (let pass = 0; pass < 3; pass++) {
    for (const [kind, fn] of Object.entries(jobs)) if (kind !== 'wishlist.track_item') await drainJobs(kind, fn);
  }
}
