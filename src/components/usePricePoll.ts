'use client';
import { useEffect, useState } from 'react';

/**
 * v0.30: while a price check the user started is pending (wishlist items, a store just added), re-fetch on a backoff
 * (2 s, 4 s, 8 s … ≈60 s in all), paused while the tab is hidden. A change in what is pending starts it over.
 * @param pendingIds Ids of what is pending, joined; empty = nothing to wait for.
 * @returns Whether it is still polling (rows say "Getting the price…" only then).
 */
export function usePricePoll(pendingIds: string, reload: () => Promise<void>): boolean {
  const [step, setStep] = useState(0);
  const [round, setRound] = useState(0);
  const [key, setKey] = useState(pendingIds);
  if (key !== pendingIds) {
    // a different set of pending items (e.g. another save): start the backoff over
    setKey(pendingIds);
    setStep(0);
  }
  const pending = pendingIds !== '';
  useEffect(() => {
    if (!pending || step >= POLL_STEPS.length) return;
    const t = setTimeout(() => {
      if (document.visibilityState === 'hidden') return setRound((r) => r + 1); // try again later, same step
      void reload().finally(() => setStep((s) => s + 1));
    }, POLL_STEPS[step]);
    return () => clearTimeout(t);
  }, [pending, step, round, reload]);
  return pending && step < POLL_STEPS.length;
}
const POLL_STEPS = [2000, 4000, 8000, 16_000, 30_000];
