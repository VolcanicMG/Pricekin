'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Notification } from '@/lib/types';
import { api, getShared, NOTIFS_CHANGED } from './api';

/** Unread notification count. Polls every 60 s while the tab is visible; call once per page and pass the count down. */
export function useUnread(): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      getShared<Notification[]>('/api/notifications')
        .then((n) => live && setUnread(n.filter((x) => !x.readAt).length))
        .catch(() => {});
    };
    // a fresh request, not the shared in-flight one, so a read made just now is reflected
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      api<Notification[]>('/api/notifications').then((n) => live && setUnread(n.filter((x) => !x.readAt).length)).catch(() => {});
    };
    load();
    const t = setInterval(load, 60_000);
    window.addEventListener(NOTIFS_CHANGED, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener(NOTIFS_CHANGED, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return unread;
}

/** Bell linking to /notifications with the unread count (from `useUnread`). */
export function Bell({ unread }: { unread: number }) {
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <Link prefetch={false} href="/notifications" className="btn btn-icon bell" aria-label={label} title={label}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && <span className="bell-count mono" aria-hidden>{unread > 99 ? '99+' : unread}</span>}
    </Link>
  );
}
