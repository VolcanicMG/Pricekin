import { redirect } from 'next/navigation';

/** v0.24: search is gone; old links land on what you track. */
export default function Page() {
  redirect('/tracking');
}
