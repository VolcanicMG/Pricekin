'use client';
import { api } from './api';

/** POST logout (H4), then clear Cache Storage (A10) and hard-navigate so no page state survives. */
export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav drops all client state
  location.assign('/login');
}

export function LogoutButton() {
  return (
    <button type="button" className="btn btn-sm" onClick={logout}>
      Log out
    </button>
  );
}
