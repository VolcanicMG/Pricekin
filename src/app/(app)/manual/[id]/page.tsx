import { requireSession } from '@/lib/auth/session';
import { ManualView } from '@/components/catalog/ManualView';

export const metadata = { title: 'Manual entry' };

export default async function ManualPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return <ManualView id={id} />;
}
