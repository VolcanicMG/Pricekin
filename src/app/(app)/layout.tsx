import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { requireSession } from '@/lib/auth/session';
import { THEME_COOKIE, parseThemePref } from '@/lib/theme';
import { AppShell } from '@/components/AppShell';
import { APP_VERSION, whatsNew } from '@/lib/whatsNewFile';

/** Signed-in shell. Pages still call requireSession() themselves (H1: layouts don't re-run on client nav). */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const s = await requireSession({ allowTotpPending: true });
  const theme = parseThemePref((await cookies()).get(THEME_COOKIE)?.value);
  const admin = s.role === 'admin' && !s.totpPending;
  return <AppShell admin={admin} theme={theme} version={APP_VERSION} releases={whatsNew(admin)}>{children}</AppShell>;
}
