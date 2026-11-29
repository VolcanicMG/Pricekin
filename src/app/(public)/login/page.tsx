import { redirect } from 'next/navigation';
import { query } from '@/lib/db';
import { LoginForm } from '@/components/auth/LoginForm';

export const metadata = { title: 'Sign in' };

// ponytail: same query as platform's needsSetup() (@/lib/auth/setup, integration only); swap to it at merge.
async function needsSetup(): Promise<boolean> {
  const [r] = await query<{ empty: boolean }>('select not exists (select 1 from users) as empty');
  return r!.empty;
}

/** First run (empty users table) goes to /setup instead of a login that can't succeed. */
export default async function Page() {
  if (await needsSetup()) redirect('/setup');
  return <LoginForm />;
}
