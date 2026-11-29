import { route } from '@/lib/http/route';
import { vapidPublicKey } from '@/lib/notify/push';
import type { VapidKey } from '@/lib/types';
import { notFound } from '@/lib/wishlist/common';

/** 404 until an admin has set up push (platform writes the keypair). */
export const GET = route({ auth: 'user', rate: 'read' }, async (): Promise<VapidKey> => {
  const publicKey = await vapidPublicKey();
  if (!publicKey) throw notFound();
  return { publicKey };
});
