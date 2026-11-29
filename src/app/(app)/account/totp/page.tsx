import { requireSession } from '@/lib/auth/session';
import { TotpEnroll } from '@/components/auth/TotpEnroll';
import { Panel } from '@/components/ui';

export const metadata = { title: 'Two-factor setup' };

export default async function Page() {
  const s = await requireSession({ allowTotpPending: true });
  return (
    <div className="page-narrow" style={{ paddingTop: 0 }}>
      <h1>Two-factor sign-in</h1>
      {s.role === 'admin' && !s.totpEnabled && <p className="note">Admins must turn on two-factor sign-in before using admin tools.</p>}
      <Panel focal>
        <TotpEnroll next={s.role === 'admin' ? '/admin' : '/account'} />
      </Panel>
    </div>
  );
}
