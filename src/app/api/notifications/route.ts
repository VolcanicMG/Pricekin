import { route } from '@/lib/http/route';
import { listNotifications } from '@/lib/notify/inbox';

export const GET = route({ auth: 'user', rate: 'read' }, async (_req, { session }) => listNotifications(session.userId));
