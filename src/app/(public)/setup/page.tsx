import { SetupForm } from '@/components/auth/SetupForm';

export const metadata = { title: 'Set up' };

export default function Page() {
  return (
    <>
      <h1>Set up Pricekin</h1>
      <p className="muted">Create the first admin account. You&apos;ll set up two-factor sign-in next.</p>
      <SetupForm />
    </>
  );
}
