import { requireSession } from '@/lib/auth/session';
import { Occasions } from '@/components/wishlist/Occasions';

export const metadata = { title: 'Occasions' };

export default async function Page() {
  await requireSession();
  return <Occasions />;
}
