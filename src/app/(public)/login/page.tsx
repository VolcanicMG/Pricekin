import { redirect } from 'next/navigation';
import { needsSetup } from '@/lib/auth/setup';
import { LoginForm } from '@/components/auth/LoginForm';

export const metadata = { title: 'Sign in' };

/** First run (empty users table) goes to /setup instead of a login that can't succeed. */
export default async function Page() {
  if (await needsSetup()) redirect('/setup');
  return <LoginForm />;
}
