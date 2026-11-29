import { requireSession } from '@/lib/auth/session';
import { Integrations } from '@/components/admin/Integrations';

export const metadata = { title: 'Admin · Integrations' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Integrations />;
}
