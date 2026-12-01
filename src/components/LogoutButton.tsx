'use client';
import { api } from './api';

/** POST logout (H4), then clear Cache Storage (A10) and hard-navigate so no page state survives. */
export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav drops all client state
  location.assign('/login');
}

/** Text button; `compact` = icon only with an aria-label and a `data-tip` the rail tooltip reads (the collapsed sidebar rail). */
export function LogoutButton({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <button type="button" className="btn btn-icon side-logout" aria-label="Log out" data-tip="Log out" onClick={logout}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
          <path d="M14 4.5H18a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-4" /><path d="M10 8l-4 4 4 4M6 12h9" />
        </svg>
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-sm" onClick={logout}>
      Log out
    </button>
  );
}
