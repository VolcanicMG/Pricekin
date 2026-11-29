import { listAudit } from '@/lib/admin/auditLog';
import { route } from '@/lib/http/route';
import { int, obj, opt, str } from '@/lib/http/validate';

const Query = obj({ before: opt(str({ min: 1, max: 200 })), limit: opt(int({ min: 1, max: 200 })) });

export const GET = route({ auth: 'admin', rate: 'read' }, async (req) =>
  listAudit(Query(Object.fromEntries(new URL(req.url).searchParams))),
);
