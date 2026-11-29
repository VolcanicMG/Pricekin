import { needsSetup } from '@/lib/auth/setup';
import { route } from '@/lib/http/route';
import type { SetupStatus } from '@/lib/types';

export const GET = route({ auth: 'none', rate: 'read' }, async (): Promise<SetupStatus> => ({ needsSetup: await needsSetup() }));
