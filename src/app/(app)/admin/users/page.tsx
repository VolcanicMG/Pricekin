import { requireSession } from '@/lib/auth/session';
import { Users } from '@/components/admin/Users';

export const metadata = { title: 'Admin · Users' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Users />;
}
