import { cookies } from 'next/headers';
import { requireSession } from '@/lib/auth/session';
import { THEME_COOKIE, parseThemePref } from '@/lib/theme';
import { Account } from '@/components/account/Account';

export const metadata = { title: 'Account' };

export default async function Page() {
  await requireSession();
  return <Account theme={parseThemePref((await cookies()).get(THEME_COOKIE)?.value)} />;
}
