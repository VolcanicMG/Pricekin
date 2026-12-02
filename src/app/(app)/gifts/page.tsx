import { requireSession } from '@/lib/auth/session';
import { Gifts, type GiftsView } from '@/components/wishlist/Gifts';
import { webSearchOn } from '@/lib/search/web';

export const metadata = { title: 'Gifts' };

const VIEWS: GiftsView[] = ['calendar', 'mine', 'groups', 'shopping'];

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const q = await searchParams;
  const view = VIEWS.find((v) => v === q.view) ?? 'calendar';
  const group = typeof q.group === 'string' ? q.group : null;
  const item = typeof q.item === 'string' ? q.item : null;
  return <Gifts view={view} group={group} item={item} compareReady={view === 'mine' && (await webSearchOn())} />;
}
