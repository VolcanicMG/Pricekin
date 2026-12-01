import { redirect } from 'next/navigation';

/** v0.16: groups live in the Gifts hub; keeps old links (invites, notifications) working. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/gifts?view=groups&group=${encodeURIComponent(id)}`);
}
