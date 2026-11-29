'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

/** Primary nav; marks the current section with aria-current and scrolls it into view on narrow screens. */
export function NavLinks({ links, label = 'Primary', className = '' }: { links: { href: string; label: string }[]; label?: string; className?: string }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [path]);
  return (
    <nav className={`nav ${className}`} aria-label={label} ref={ref}>
      {links.map((l) => (
        <Link prefetch={false} key={l.href} href={l.href} aria-current={path === l.href || path.startsWith(`${l.href}/`) ? 'page' : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
