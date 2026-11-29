'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  ['users', 'Users'],
  ['invites', 'Invites'],
  ['settings', 'Settings'],
  ['integrations', 'Integrations'],
  ['ai', 'AI'],
  ['audit', 'Audit'],
] as const;

export function AdminNav() {
  const path = usePathname();
  return (
    <nav className="nav pk-subnav" aria-label="Admin">
      {TABS.map(([slug, label]) => (
        <Link key={slug} href={`/admin/${slug}`} aria-current={path === `/admin/${slug}` ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
