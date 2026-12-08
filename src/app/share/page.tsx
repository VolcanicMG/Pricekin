import { ShareLanding } from '@/components/wishlist/ShareLanding';
import { parseShare } from '@/components/wishlist/share';

export const metadata = { title: 'Add to wishlist' };

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

/**
 * PWA share target (`manifest.webmanifest` `share_target`, GET). Outside the signed-in group on purpose: the
 * share is parked in this tab first, so it survives the sign-in redirect.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return (
    <main id="main" className="page-narrow">
      <ShareLanding shared={parseShare({ title: one(q.title), text: one(q.text), url: one(q.url) })} />
    </main>
  );
}
