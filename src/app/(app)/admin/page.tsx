import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/session';

export default async function Page() {
  await requireSession({ admin: true });
  redirect('/admin/users');
}
