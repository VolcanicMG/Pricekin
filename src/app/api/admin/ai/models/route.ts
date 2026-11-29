import { getAiConfig } from '@/lib/ai/config';
import { listModels } from '@/lib/ai/providers';
import { getSecret } from '@/lib/crypto/secrets';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';

// Uses the stored key server-side; the key never leaves the process.
export const GET = route({ auth: 'admin', rate: 'expensive', stepUp: true }, async () => {
  const { provider } = await getAiConfig();
  const key = provider && (await getSecret('ai_key'));
  if (!provider || !key) throw new HttpError('ai_unavailable', 503, 'choose a provider and enter its key first');
  return { models: await listModels(provider, key) };
});
