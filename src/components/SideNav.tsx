'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ThemePref } from '@/lib/theme';
import { Bell, useUnread } from './Bell';
import { LogoutButton } from './LogoutButton';
import { ThemeCycle } from './ThemeToggle';

// Icons: hand-drawn for Pricekin, 24-unit grid, drawn with stroke="currentColor" at 1.75.
const ICONS = {
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  saved: <path d="M7 3.5h10a1 1 0 0 1 1 1V20l-6-4-6 4V4.5a1 1 0 0 1 1-1z" />,
  tracking: <><path d="M3 17l5-5 4 3 8-8" /><path d="M15 7h5v5" /></>,
  wishlist: <path d="M12 20s-7.5-4.6-7.5-10A4.25 4.25 0 0 1 12 7.3 4.25 4.25 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z" />,
  groups: <><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="16.5" cy="9.5" r="2.5" /><path d="M15.5 14.2a4.5 4.5 0 0 1 5 4.8" /></>,
  shopping: <><path d="M5 8h14l-1 12H6L5 8z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /></>,
  occasions: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  account: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></>,
  admin: <><path d="M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z" /><path d="M9 12l2 2 4-4" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
} satisfies Record<string, ReactNode>;
type IconName = keyof typeof ICONS;

/** 20px stroke icon; always decorative (the label carries the meaning). */
function Icon({ name }: { name: IconName }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {ICONS[name]}
    </svg>
  );
}

type Item = { href: string; label: string; icon: IconName };
const GROUPS: { label: string; items: Item[] }[] = [
  { label: 'Find', items: [{ href: '/search', label: 'Search', icon: 'search' }, { href: '/saved-searches', label: 'Saved', icon: 'saved' }, { href: '/tracking', label: 'Tracking', icon: 'tracking' }] },
  // Reveals has no tab: its UI moves onto item cards and notifications (the /reveals page stays reachable for now).
  { label: 'Gifts', items: [{ href: '/wishlist', label: 'Wishlist', icon: 'wishlist' }, { href: '/groups', label: 'Groups', icon: 'groups' }, { href: '/shopping', label: 'Shopping', icon: 'shopping' }, { href: '/occasions', label: 'Occasions', icon: 'occasions' }] },
  { label: 'You', items: [{ href: '/account', label: 'Account', icon: 'account' }] },
];
const ADMIN: Item = { href: '/admin', label: 'Admin', icon: 'admin' };
const NARROW = '(max-width: 899.98px)';

/**
 * Signed-in chrome. Wide screens: a sticky left sidebar (brand, grouped nav, bell/theme/logout at the foot).
 * Narrow screens: a slim top bar (menu, brand, bell) whose menu opens the same sidebar as a drawer; while open,
 * the rest of the page is `inert` (focus stays in the drawer), Esc/scrim/link closes it and focus returns to the menu button.
 */
export function SideNav({ admin, theme, children }: { admin: boolean; theme: ThemePref; children: ReactNode }) {
  const path = usePathname();
  const unread = useUnread();
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const navId = useId();
  const groups = admin ? GROUPS.map((g) => (g.label === 'You' ? { ...g, items: [...g.items, ADMIN] } : g)) : GROUPS;

  // Focus moves only after the commit: the drawer must be visible and the top bar no longer inert.
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!open) {
      if (restoreFocus.current) menuBtn.current?.focus();
      restoreFocus.current = false;
      return;
    }
    closeBtn.current?.focus();
    const mq = window.matchMedia(NARROW);
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { restoreFocus.current = true; close(); } };
    document.addEventListener('keydown', onKey);
    mq.addEventListener('change', close);
    return () => { document.removeEventListener('keydown', onKey); mq.removeEventListener('change', close); };
  }, [open]);

  const shut = () => { restoreFocus.current = true; setOpen(false); };
  const isCurrent = (href: string) => path === href || path.startsWith(`${href}/`);

  return (
    <div className="app">
      <a href="#main" className="skip-link" inert={open}>Skip to content</a>
      <header className="topbar" inert={open}>
        <button ref={menuBtn} type="button" className="btn btn-icon" aria-label="Menu" aria-expanded={open} aria-controls={navId} onClick={() => setOpen(true)}>
          <Icon name="menu" />
        </button>
        <a href="/search" className="brand" aria-label="Pricekin home">
          <span className="dot dot-live" aria-hidden />
          <span className="brand-word">Pricekin</span>
        </a>
        <Bell unread={unread} />
      </header>

      <div className="scrim" hidden={!open} onClick={shut} />
      <aside id={navId} className={`side ${open ? 'side-open' : ''}`} aria-label="Sidebar">
        <div className="side-head">
          <a href="/search" className="brand" aria-label="Pricekin home">
            <span className="dot dot-live" aria-hidden />
            <span className="brand-word">Pricekin</span>
          </a>
          <button ref={closeBtn} type="button" className="btn btn-icon side-close" aria-label="Close menu" onClick={shut}>
            <Icon name="close" />
          </button>
        </div>
        <nav className="side-nav" aria-label="Primary">
          {groups.map((g) => (
            <div key={g.label} className="side-group">
              <p className="side-group-label" id={`${navId}-${g.label}`}>{g.label}</p>
              <ul aria-labelledby={`${navId}-${g.label}`}>
                {g.items.map((it) => (
                  <li key={it.href}>
                    <Link prefetch={false} href={it.href} className="side-link" aria-current={isCurrent(it.href) ? 'page' : undefined} onClick={() => setOpen(false)}>
                      <Icon name={it.icon} />
                      <span className="trunc">{it.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <Bell unread={unread} />
          <ThemeCycle initial={theme} />
          <LogoutButton />
        </div>
      </aside>

      <main id="main" className="page" inert={open}>{children}</main>
    </div>
  );
}
