import { requireSession } from '@/lib/auth/session';
import { Settings } from '@/components/admin/Settings';

export const metadata = { title: 'Admin · Settings' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Settings />;
}
