import { requireSession } from '@/lib/auth/session';
import { getAiConfig } from '@/lib/ai/config';
import { hasSearchableProducts } from '@/lib/search/search';
import { SearchView } from '@/components/catalog/SearchView';

export const metadata = { title: 'Search' };

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; ai?: string | string[] }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const q = typeof sp.q === 'string' ? sp.q : '';
  const [hasProducts, ai] = await Promise.all([hasSearchableProducts(s.userId), getAiConfig()]);
  return <SearchView initialQ={q} initialAi={sp.ai === '1'} hasProducts={hasProducts} aiReady={!!(ai.provider && ai.model)} />;
}
