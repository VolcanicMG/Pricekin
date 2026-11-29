import { requireSession } from '@/lib/auth/session';
import { Groups } from '@/components/wishlist/Groups';

export const metadata = { title: 'Groups' };

export default async function Page() {
  await requireSession();
  return <Groups />;
}
