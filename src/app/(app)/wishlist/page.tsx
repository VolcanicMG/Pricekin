import { requireSession } from '@/lib/auth/session';
import { Wishlist } from '@/components/wishlist/Wishlist';

export const metadata = { title: 'Wishlist' };

export default async function Page() {
  await requireSession();
  return <Wishlist />;
}
