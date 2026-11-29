import type { ReactNode } from 'react';
import { NavLinks } from './NavLinks';
import { Bell } from './Bell';
import { LogoutButton } from './LogoutButton';

const LINKS = [
  { href: '/search', label: 'Search' },
  { href: '/saved-searches', label: 'Saved' },
  { href: '/tracking', label: 'Tracking' },
  { href: '/wishlist', label: 'Wishlist' },
  { href: '/groups', label: 'Groups' },
  { href: '/shopping', label: 'Shopping' },
  { href: '/reveals', label: 'Reveals' },
  { href: '/occasions', label: 'Occasions' },
  { href: '/account', label: 'Account' },
];

/** Signed-in chrome: brand, scrolling nav, bell, logout. Admin link only for admins. */
export function AppShell({ admin, children }: { admin: boolean; children: ReactNode }) {
  const links = admin ? [...LINKS, { href: '/admin', label: 'Admin' }] : LINKS;
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="shell-bar">
        <div className="shell-inner">
          <a href="/search" className="brand" aria-label="Pricekin home">
            <span className="dot dot-live" aria-hidden />
            <span className="brand-word">Pricekin</span>
          </a>
          <NavLinks links={links} />
          <Bell />
          <LogoutButton />
        </div>
      </header>
      <main id="main" className="page">{children}</main>
    </>
  );
}
