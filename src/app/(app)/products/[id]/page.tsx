import { requireSession } from '@/lib/auth/session';
import { ProductView } from '@/components/catalog/ProductView';

export const metadata = { title: 'Product' };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return <ProductView id={id} />;
}
