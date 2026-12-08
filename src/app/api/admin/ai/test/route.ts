import { AiError, callClaude } from '@/lib/ai/claude';
import { getAiConfig } from '@/lib/ai/config';
import { getSecret } from '@/lib/crypto/secrets';
import { route } from '@/lib/http/route';

/**
 * v0.31 "Test": one tiny call (no tools) with the stored key and chosen model. Answers `{ ok }` or the error class
 * (`not_configured`, `auth`, `rate_limited`, `bad_request`, `overloaded`, `unavailable`, `bad_response`), never the
 * provider's text. Step-up like the other AI settings; costs a few tokens.
 */
export const POST = route({ auth: 'admin', rate: 'expensive', stepUp: true }, async () => {
  const [cfg, key] = await Promise.all([getAiConfig(), getSecret('ai_key')]);
  if (!key) return { ok: false, error: 'not_configured' };
  try {
    await callClaude(key, { model: cfg.model, max_tokens: 64, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with the single word OK.' }] }, AbortSignal.timeout(30_000));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof AiError ? e.kind : 'unavailable' };
  }
});
