import { route } from '@/lib/http/route';
import { body } from '@/lib/http/validate';
import { subscribe, subscribeBody, unsubscribe, unsubscribeBody } from '@/lib/notify/push';

/** 204 whether new, refreshed, or owned by someone else (N1: no endpoint oracle). */
export const POST = route({ auth: 'user', rate: 'write' }, async (req, { session }) => {
  await subscribe(session.userId, await body(req, subscribeBody));
});

export const DELETE = route({ auth: 'user', rate: 'write' }, async (req, { session }) => {
  await unsubscribe(session.userId, (await body(req, unsubscribeBody)).endpoint);
});
