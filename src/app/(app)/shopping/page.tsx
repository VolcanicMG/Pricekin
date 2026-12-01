import { redirect } from 'next/navigation';

/** v0.16: moved into the Gifts hub. */
export default function Page() {
  redirect('/gifts?view=shopping');
}
