import { SignupForm } from '@/components/auth/SignupForm';

export const metadata = { title: 'Sign up' };

export default function Page() {
  return (
    <>
      <h1>Request an account</h1>
      <p className="muted small">New accounts need an admin&apos;s approval, or an invite link.</p>
      <SignupForm />
    </>
  );
}
