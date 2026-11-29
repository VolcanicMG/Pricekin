import { listUsers } from '@/lib/admin/users';
import { route } from '@/lib/http/route';

export const GET = route({ auth: 'admin', rate: 'read' }, async () => listUsers());
