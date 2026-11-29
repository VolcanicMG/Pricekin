import { requireSession } from '@/lib/auth/session';
import { TrackingView } from '@/components/catalog/TrackingView';

export const metadata = { title: 'Tracking' };

export default async function TrackingPage() {
  await requireSession();
  return <TrackingView />;
}
