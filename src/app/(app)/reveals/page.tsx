import { requireSession } from '@/lib/auth/session';
import { Reveals } from '@/components/wishlist/Reveals';

export const metadata = { title: 'Reveals' };

export default async function Page() {
  await requireSession();
  return <Reveals />;
}
