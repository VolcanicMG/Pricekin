'use client';
import { useEffect } from 'react';

/** Registers the static-asset service worker (public/sw.js). */
export function SwRegister() {
  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  return null;
}
