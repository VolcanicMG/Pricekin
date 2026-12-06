import { redirect } from 'next/navigation';

/** v0.24: saved searches are gone; old links land on what you track. */
export default function Page() {
  redirect('/tracking');
}
