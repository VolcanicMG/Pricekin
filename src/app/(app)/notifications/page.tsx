import { requireSession } from '@/lib/auth/session';
import { Notifications } from '@/components/wishlist/Notifications';

export const metadata = { title: 'Notifications' };

export default async function Page() {
  await requireSession();
  return <Notifications />;
}
