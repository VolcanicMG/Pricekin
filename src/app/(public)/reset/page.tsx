import { ResetForm } from '@/components/auth/ResetForm';

export const metadata = { title: 'Reset password' };

export default function Page() {
  return (
    <>
      <h1>Reset password</h1>
      <ResetForm />
    </>
  );
}
