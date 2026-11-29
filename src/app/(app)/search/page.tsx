import { requireSession } from '@/lib/auth/session';
import { SearchView } from '@/components/catalog/SearchView';

export const metadata = { title: 'Search' };

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; ai?: string | string[] }> }) {
  await requireSession();
  const sp = await searchParams;
  const q = typeof sp.q === 'string' ? sp.q : '';
  return <SearchView initialQ={q} initialAi={sp.ai === '1'} />;
}
