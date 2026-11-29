import { route } from '@/lib/http/route';

export const GET = route({ auth: 'none', rate: 'read', csrf: false }, async () => ({ ok: true }));
