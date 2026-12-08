'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react';
import type { ThemePref } from '@/lib/theme';
import { Bell, useUnread } from './Bell';
import { LogoutButton } from './LogoutButton';
import { CountPill, newLabel, useNewGifts } from './NewGifts';
import { ThemeCycle } from './ThemeToggle';
import { WhatsNew } from './WhatsNew';
import type { Release } from '@/lib/whatsNew';

// Icons: hand-drawn for Pricekin, 24-unit grid, drawn with stroke="currentColor" at 1.75.
const ICONS = {
  tracking: <><path d="M3 17l5-5 4 3 8-8" /><path d="M15 7h5v5" /></>,
  gift: <><rect x="3.5" y="8.5" width="17" height="4" rx="1" /><path d="M5 12.5V20h14v-7.5M12 8.5V20" /><path d="M12 8.5C10.5 5 7 4.5 7 6.5S10 8.5 12 8.5zM12 8.5c1.5-3.5 5-4 5-2s-3 2-5 2z" /></>,
  account: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></>,
  admin: <><path d="M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z" /><path d="M9 12l2 2 4-4" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  collapse: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M9 4.5v15M15.5 10l-2 2 2 2" /></>,
  expand: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M9 4.5v15M13.5 10l2 2-2 2" /></>,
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
  { label: 'Track', items: [{ href: '/tracking', label: 'Tracking', icon: 'tracking' }] },
  // v0.16: one Gifts hub (calendar, my wishlist, groups, shopping); the old pages redirect into it.
  { label: 'Gifts', items: [{ href: '/gifts', label: 'Gifts', icon: 'gift' }] },
  { label: 'You', items: [{ href: '/account', label: 'Account', icon: 'account' }] },
];
const ADMIN: Item = { href: '/admin', label: 'Admin', icon: 'admin' };
const NARROW = '(max-width: 899.98px)';
// Wide-screen rail preference; per browser, never sent anywhere. `memo` covers blocked storage (this page only).
const COLLAPSE_KEY = 'pk_side_collapsed';
const COLLAPSE_EVENT = 'pk-side-collapsed';
let memo = false;
const readCollapsed = () => {
  try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return memo; }
};
const writeCollapsed = (v: boolean) => {
  memo = v;
  try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(COLLAPSE_EVENT));
};
const subscribeCollapsed = (cb: () => void) => {
  window.addEventListener('storage', cb);
  window.addEventListener(COLLAPSE_EVENT, cb);
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(COLLAPSE_EVENT, cb); };
};

/**
 * Signed-in chrome. Wide screens: a sticky left sidebar (brand, grouped nav, bell/theme/logout at the foot).
 * Narrow screens: a slim top bar (menu, brand, bell) whose menu opens the same sidebar as a drawer; while open,
 * the rest of the page is `inert` (focus stays in the drawer), Esc/scrim/link closes it and focus returns to the menu button.
 * Wide screens can collapse the sidebar to an icon-only rail (remembered in localStorage); rail links carry an
 * `aria-label` and show their label as a tooltip on hover and keyboard focus. The drawer is always full width.
 */
export function SideNav({ admin, theme, version, releases, children }: { admin: boolean; theme: ThemePref; version: string; releases: Release[]; children: ReactNode }) {
  const path = usePathname();
  const unread = useUnread();
  const fresh = useNewGifts();
  const [open, setOpen] = useState(false);
  const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);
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

  const toggleCollapsed = () => writeCollapsed(!collapsed);

  // Rail tooltips: one fixed-position label next to the hovered/focused control, so the rail can keep scrolling
  // (overflow-y: auto) on short screens without clipping them. Wide screens only; the drawer shows full labels.
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const showTip = (e: SyntheticEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
    if (!collapsed || !el || window.matchMedia(NARROW).matches) return setTip(null);
    const r = el.getBoundingClientRect();
    setTip({ text: el.dataset.tip!, top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hideTip = () => setTip(null);

  const shut = () => { restoreFocus.current = true; setOpen(false); };
  const isCurrent = (href: string) => path === href || path.startsWith(`${href}/`);

  return (
    <div className={`app ${collapsed ? 'app-rail' : ''}`}>
      <a href="#main" className="skip-link" inert={open}>Skip to content</a>
      <header className="topbar" inert={open}>
        <button ref={menuBtn} type="button" className="btn btn-icon" aria-label="Menu" aria-expanded={open} aria-controls={navId} onClick={() => setOpen(true)}>
          <Icon name="menu" />
        </button>
        <a href="/tracking" className="brand" aria-label="Pricekin home">
          <span className="dot dot-live" aria-hidden />
          <span className="brand-word">Pricekin</span>
        </a>
        <Bell unread={unread} />
      </header>

      <div className="scrim" hidden={!open} onClick={shut} />
      <aside id={navId} className={`side ${open ? 'side-open' : ''}`} aria-label="Sidebar"
        onMouseOver={showTip} onFocus={showTip} onMouseLeave={hideTip} onBlur={hideTip} onScroll={hideTip}>
        <div className="side-head">
          <a href="/tracking" className="brand" aria-label="Pricekin home">
            <span className="dot dot-live" aria-hidden />
            <span className="brand-word">Pricekin</span>
          </a>
          <button ref={closeBtn} type="button" className="btn btn-icon side-close" aria-label="Close menu" onClick={shut}>
            <Icon name="close" />
          </button>
          <button type="button" className="btn btn-icon side-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} aria-controls={`${navId}-nav`} data-tip={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleCollapsed}>
            <Icon name={collapsed ? 'expand' : 'collapse'} />
          </button>
        </div>
        <nav id={`${navId}-nav`} className="side-nav" aria-label="Primary">
          {groups.map((g) => (
            <div key={g.label} className="side-group">
              <p className="side-group-label" id={`${navId}-${g.label}`}>{g.label}</p>
              <ul aria-labelledby={`${navId}-${g.label}`}>
                {g.items.map((it) => (
                  <li key={it.href}>
                    <Link prefetch={false} href={it.href} className="side-link" aria-current={isCurrent(it.href) ? 'page' : undefined} aria-label={it.href === '/gifts' ? newLabel(it.label, fresh.total) : it.label} title={collapsed ? undefined : it.label} data-tip={it.label} onClick={() => setOpen(false)}>
                      <Icon name={it.icon} />
                      <span className="trunc side-label" aria-hidden>{it.label}</span>
                      {it.href === '/gifts' && <CountPill n={fresh.total} />}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <WhatsNew version={version} releases={releases} rail={collapsed} />
        <div className="side-foot">
          <Bell unread={unread} />
          <ThemeCycle initial={theme} />
          <LogoutButton compact={collapsed} />
        </div>
      </aside>
      {tip && <div className="rail-tip" style={{ top: tip.top, left: tip.left }} aria-hidden>{tip.text}</div>}

      <main id="main" className="page" inert={open}>{children}</main>
    </div>
  );
}
