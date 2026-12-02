import { requireSession } from '@/lib/auth/session';
import { ProductView } from '@/components/catalog/ProductView';
import { webSearchOn } from '@/lib/search/web';

export const metadata = { title: 'Product' };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return <ProductView id={id} compareReady={await webSearchOn()} />;
}
