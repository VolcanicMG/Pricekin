'use client';
import { useEffect } from 'react';

/**
 * Registers the static-asset service worker (public/sw.js). Under `next dev` it unregisters it and clears its
 * caches instead: sw.js serves `/_next/static/` cache-first, which is safe only for production's content-hashed chunks.
 */
export function SwRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV === 'development') {
      void navigator.serviceWorker.getRegistrations().then((rs) => Promise.all(rs.map((r) => r.unregister()))).catch(() => {});
      void caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))).catch(() => {});
      return;
    }
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  return null;
}
