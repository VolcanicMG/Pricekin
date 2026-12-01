import 'server-only';
import { putSetting } from '@/lib/admin/settings';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import type { AiConfig, AiProvider } from '@/lib/types';

/** v0.4 providers (fixed hosts). */
export const AI_PROVIDERS = ['anthropic', 'openai'] as const satisfies readonly AiProvider[];
/** Defaults when `app_settings.ai` is absent: AI off, no daily limits (v0.17: 0 = unlimited). */
export const DEFAULT_AI: AiConfig = { provider: null, model: null, dailyPerUser: 0, dailyGlobal: 0 };
/** Model ids as providers list them. */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

const nat = (v: unknown, max: number, d: number) => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : d);

/** `app_settings.ai`, re-validated on read (rows are data). */
export async function getAiConfig(db?: Db): Promise<AiConfig> {
  const [r] = await query<{ value: Partial<AiConfig> }>("select value from app_settings where key = 'ai'", [], db);
  const v = r?.value ?? {};
  const provider = AI_PROVIDERS.find((p) => p === v.provider) ?? null;
  return {
    provider,
    model: provider && typeof v.model === 'string' && MODEL_ID.test(v.model) ? v.model : null,
    dailyPerUser: nat(v.dailyPerUser, 10_000, DEFAULT_AI.dailyPerUser),
    dailyGlobal: nat(v.dailyGlobal, 1_000_000, DEFAULT_AI.dailyGlobal),
  };
}

/**
 * PUT /api/admin/ai (step-up on the route). A provider change makes the stored `ai_key` unopenable
 * (AAD `ai_key|<provider>`), so the admin must re-enter the key; SecretStatus shows it.
 */
export async function putAiConfig(actorId: string, ipPrefix: string, cfg: AiConfig): Promise<AiConfig> {
  const next: AiConfig = { ...cfg, model: cfg.provider ? cfg.model : null };
  await tx(async (c) => {
    const prev = await getAiConfig(c);
    await putSetting('ai', next, actorId, c);
    await audit(
      { action: 'ai.config', actorId, ipPrefix, meta: { provider: next.provider, model: next.model, providerChanged: prev.provider !== next.provider, dailyPerUser: next.dailyPerUser, dailyGlobal: next.dailyGlobal } },
      c,
    );
  });
  return getAiConfig();
}
