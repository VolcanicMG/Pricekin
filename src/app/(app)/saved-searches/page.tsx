import { requireSession } from '@/lib/auth/session';
import { SavedSearches } from '@/components/catalog/SavedSearches';

export const metadata = { title: 'Saved searches' };

export default async function Page() {
  await requireSession();
  return <SavedSearches />;
}
