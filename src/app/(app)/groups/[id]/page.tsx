import { requireSession } from '@/lib/auth/session';
import { GroupView } from '@/components/wishlist/GroupView';

export const metadata = { title: 'Group' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return <GroupView id={id} />;
}
