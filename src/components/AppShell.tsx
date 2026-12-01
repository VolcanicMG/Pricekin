import type { ReactNode } from 'react';
import { SideNav } from './SideNav';
import type { ThemePref } from '@/lib/theme';

/** Signed-in chrome: the sidebar shell with skip link (Admin link only for admins). `theme` is the server-read preference. */
export function AppShell({ admin, theme, children }: { admin: boolean; theme: ThemePref; children: ReactNode }) {
  return <SideNav admin={admin} theme={theme}>{children}</SideNav>;
}
