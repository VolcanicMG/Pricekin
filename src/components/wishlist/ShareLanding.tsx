'use client';
import { useEffect } from 'react';
import { SHARE_KEY, type Shared } from './share';

/** Parks the share for this tab, then opens My wishlist (sign-in first if needed; the share survives it). */
export function ShareLanding({ shared }: { shared: Shared }) {
  useEffect(() => {
    try {
      sessionStorage.setItem(SHARE_KEY, JSON.stringify(shared));
    } catch {
      // storage off: the wishlist still opens, just without the prefill
    }
    location.replace('/gifts?view=mine');
  }, [shared]);
  return <p className="muted" role="status">Opening your wishlist…</p>;
}
