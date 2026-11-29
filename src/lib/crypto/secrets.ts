import 'server-only';
import type { SecretName } from '@/lib/types';

// C6 env fallbacks; vapid_private_key has none.
const ENV_FALLBACK: Partial<Record<SecretName, string>> = {
  bestbuy_api_key: 'BESTBUY_API_KEY',
  ebay_client_id: 'EBAY_CLIENT_ID',
  ebay_client_secret: 'EBAY_CLIENT_SECRET',
  ai_key: 'AI_API_KEY',
};

/**
 * Plaintext of a secret, in-process only (C4): never log or return it.
 * Day-0 stub: env fallback (C6) only; the `app_secrets` envelope path (C1/C2) is platform's.
 * @returns The value, or null if not configured.
 */
export async function getSecret(name: SecretName): Promise<string | null> {
  const env = ENV_FALLBACK[name];
  const v = env ? process.env[env] : undefined;
  if (v) return v;
  throw new Error('getSecret: app_secrets not implemented');
}
