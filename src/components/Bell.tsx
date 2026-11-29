'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Notification } from '@/lib/types';
import { api } from './api';

/** Unread-count bell linking to /notifications. Polls every 60 s while the tab is visible. */
export function Bell() {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api<Notification[]>('/api/notifications')
        .then((n) => live && setUnread(n.filter((x) => !x.readAt).length))
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, []);
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <Link prefetch={false} href="/notifications" className="btn btn-icon bell" aria-label={label} title={label}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && <span className="bell-count mono" aria-hidden>{unread > 99 ? '99+' : unread}</span>}
    </Link>
  );
}
