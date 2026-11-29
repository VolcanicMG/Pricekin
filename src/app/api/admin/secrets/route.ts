import { secretStatus } from '@/lib/crypto/secrets';
import { route } from '@/lib/http/route';

export const GET = route({ auth: 'admin', rate: 'read', stepUp: true }, async () => secretStatus());
