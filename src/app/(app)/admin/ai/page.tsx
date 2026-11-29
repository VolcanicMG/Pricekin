import { requireSession } from '@/lib/auth/session';
import { Ai } from '@/components/admin/Ai';

export const metadata = { title: 'Admin · AI' };

export default async function Page() {
  await requireSession({ admin: true });
  return <Ai />;
}
