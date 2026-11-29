import { getAiConfig } from '@/lib/ai/config';
import { complete } from '@/lib/ai/providers';
import { getSecret } from '@/lib/crypto/secrets';
import { route } from '@/lib/http/route';

// Runs one tiny call; answers ok or not, never the provider's error text.
export const POST = route({ auth: 'admin', rate: 'expensive', stepUp: true }, async () => {
  const { provider, model } = await getAiConfig();
  const key = provider && (await getSecret('ai_key'));
  if (!provider || !model || !key) return { ok: false };
  try {
    await complete(provider, key, model, 'Reply with the single word OK.', 'ping', 16);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});
