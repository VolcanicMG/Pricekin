import type { ReactNode } from 'react';
import { requireSession } from '@/lib/auth/session';
import { AppShell } from '@/components/AppShell';

/** Signed-in shell. Pages still call requireSession() themselves (H1: layouts don't re-run on client nav). */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const s = await requireSession({ allowTotpPending: true });
  return <AppShell admin={s.role === 'admin' && !s.totpPending}>{children}</AppShell>;
}
