import type { ReactNode } from 'react';
import { requireSession } from '@/lib/auth/session';
import { AdminNav } from '@/components/admin/AdminNav';

/** Admin section chrome; each page still calls requireSession({ admin: true }) (H1). */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireSession({ admin: true });
  return (
    <div className="stack">
      <h1>Admin</h1>
      <AdminNav />
      {children}
    </div>
  );
}
