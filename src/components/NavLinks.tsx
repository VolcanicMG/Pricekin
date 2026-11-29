'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Primary nav; marks the current section with aria-current. */
export function NavLinks({ links }: { links: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Primary">
      {links.map((l) => (
        <Link key={l.href} href={l.href} aria-current={path === l.href || path.startsWith(`${l.href}/`) ? 'page' : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
