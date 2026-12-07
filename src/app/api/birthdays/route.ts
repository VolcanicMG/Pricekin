import { route } from '@/lib/http/route';
import { birthdaysFor } from '@/lib/wishlist/birthdays';

/** v0.30: your birthday and the ones fellow group members share (Gifts calendar). */
export const GET = route({ auth: 'user', rate: 'read' }, async (_req, ctx) => birthdaysFor(ctx.session.userId));
