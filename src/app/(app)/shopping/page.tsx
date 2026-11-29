import { requireSession } from '@/lib/auth/session';
import { Shopping } from '@/components/wishlist/Shopping';

export const metadata = { title: 'Shopping list' };

export default async function Page() {
  await requireSession();
  return <Shopping />;
}
