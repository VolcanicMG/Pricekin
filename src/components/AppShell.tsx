import type { ReactNode } from 'react';
import { SideNav } from './SideNav';
import type { ThemePref } from '@/lib/theme';
import type { Release } from '@/lib/whatsNew';

/**
 * Signed-in chrome: the sidebar shell with skip link (Admin link only for admins). `theme` is the server-read preference;
 * `version` + `releases` feed the sidebar's "What's new" (v0.28).
 */
export function AppShell({ admin, theme, version, releases, children }: { admin: boolean; theme: ThemePref; version: string; releases: Release[]; children: ReactNode }) {
  return <SideNav admin={admin} theme={theme} version={version} releases={releases}>{children}</SideNav>;
}
