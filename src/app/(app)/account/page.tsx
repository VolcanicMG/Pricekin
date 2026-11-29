import { requireSession } from '@/lib/auth/session';
import { Account } from '@/components/account/Account';

export const metadata = { title: 'Account' };

export default async function Page() {
  await requireSession();
  return <Account />;
}
