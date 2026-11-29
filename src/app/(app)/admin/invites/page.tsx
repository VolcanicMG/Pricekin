import { requireSession } from '@/lib/auth/session';
import { Invites } from '@/components/admin/Invites';

export const metadata = { title: 'Admin · Invites' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Invites />;
}
