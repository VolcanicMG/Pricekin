'use client';
import { useCallback, useEffect, useState } from 'react';
import type { ApiError, ErrorCode } from '@/lib/types';

/** A failed API call, carrying the contract's typed error code (H9). */
export class ApiFailure extends Error {
  constructor(public code: ErrorCode, message: string, public status: number) {
    super(message);
  }
}

// Dev-only: NEXT_PUBLIC_FIXTURES=1 serves DTO fixtures; always off in production builds (W18-1).
const FIXTURES = process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_FIXTURES === '1';

/**
 * Same-origin JSON call to `/api/**`. Every mutation carries `x-pricekin: 1` (H5).
 * @returns The parsed body (undefined for 204).
 * @throws ApiFailure with the server's error code.
 */
/** Window event fired after any successful change to notifications (read, answered, removed); the bell listens. */
export const NOTIFS_CHANGED = 'pk-notifications-changed';
const NOTIF_PATHS = /^\/api\/(notifications|group-invitations|reveals)(\/|\?|$)/;

export async function api<T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  if (FIXTURES) {
    const { fixture } = await import('./fixtures');
    return fixture(method, path, init.body) as T;
  }
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      ...(method === 'GET' ? {} : { 'x-pricekin': '1' }),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.ok && method !== 'GET' && NOTIF_PATHS.test(path) && typeof window !== 'undefined') window.dispatchEvent(new Event(NOTIFS_CHANGED));
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as ApiError | null)?.error;
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav on session loss
    if (res.status === 401 && typeof window !== 'undefined' && !location.pathname.startsWith('/login')) location.assign('/login');
    // v0.13: the TOTP policy now covers this account (possibly mid-session); only enrollment works.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav to the enrollment page
    if (err?.code === 'totp_enroll_required' && typeof window !== 'undefined' && location.pathname !== '/account/totp') location.assign('/account/totp');
    throw new ApiFailure(err?.code ?? 'internal', err?.message ?? `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

/** Platform: 409 when the last active admin would delete, suspend or demote themselves (v0.27 owner refusals keep the server's text). */
export const lastAdmin = (e: unknown): never => {
  if (e instanceof ApiFailure && e.code === 'conflict' && !/owner/.test(e.message)) throw new ApiFailure('conflict', "You're the last admin. Make someone else an admin first.", 409);
  throw e;
};

/** Human message for an error code; step-up and TOTP codes point at the fix. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'Something went wrong. Try again.';
  switch (e.code) {
    case 'step_up_required': return 'Confirm your password (and code, if you use two-factor) to continue.';
    case 'rate_limited': return 'Too many requests. Wait a moment and try again.';
    case 'busy': return 'The server is busy. Try again in a few seconds.';
    case 'not_found': return 'Not found.';
    case 'csrf': return 'Request blocked. Reload the page and try again.';
    default: return e.message;
  }
}

const inflight = new Map<string, Promise<unknown>>();

/**
 * GET that shares one in-flight request per path: components mounting together (the side nav's unread count and
 * My wishlist both read `/api/notifications`) cost one request against nginx's per-IP budget. Mount loads only;
 * `reload()` after a mutation always fetches fresh.
 */
export function getShared<T>(path: string): Promise<T> {
  let p = inflight.get(path);
  if (!p) {
    p = api<T>(path).finally(() => inflight.delete(path));
    inflight.set(path, p);
  }
  return p as Promise<T>;
}

/**
 * Loads a GET endpoint on mount. `reload()` refetches; `setData` allows optimistic edits.
 * @param path API path, or null to skip.
 */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(path !== null);
  const reload = useCallback(async (shared = false) => {
    if (path === null) return;
    setLoading(true);
    try {
      setData(await (shared ? getShared<T>(path) : api<T>(path)));
      setError(undefined);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
    void reload(true);
  }, [reload]);
  return { data, error, loading, reload: useCallback(() => reload(), [reload]), setData };
}

/** Formats integer cents in the instance currency. */
export function money(cents: number | null | undefined, currency = 'USD'): string {
  if (cents === null || cents === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
}

/** Parses a user-typed amount ("12.99") into integer cents, or null. */
export function toCents(s: string): number | null {
  const t = s.trim().replace(/[^0-9.]/g, '');
  if (!t || !/^\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** Relative time in the viewer's locale ("3 days ago", "yesterday"); falls back to the date after a year. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const a = Math.abs(s);
  if (a < 60) return rtf.format(0, 'second');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day');
  if (a < 365 * 86_400) return rtf.format(Math.round(s / (30 * 86_400)), 'month');
  return when(iso);
}

/** Short date (or date+time) in the viewer's locale. */
export function when(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}
