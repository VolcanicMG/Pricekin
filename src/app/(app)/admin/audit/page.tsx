import { requireSession } from '@/lib/auth/session';
import { Audit } from '@/components/admin/Audit';

export const metadata = { title: 'Admin · Audit' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Audit />;
}
