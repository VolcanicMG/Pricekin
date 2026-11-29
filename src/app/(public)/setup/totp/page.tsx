import { requireSession } from '@/lib/auth/session';
import { TotpEnroll } from '@/components/auth/TotpEnroll';

export const metadata = { title: 'Two-factor setup' };

export default async function Page() {
  const s = await requireSession({ allowTotpPending: true });
  return (
    <>
      <h1>Two-factor sign-in</h1>
      <TotpEnroll next={s.role === 'admin' ? '/admin' : '/search'} />
    </>
  );
}
