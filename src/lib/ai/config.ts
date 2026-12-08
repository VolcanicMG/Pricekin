import 'server-only';
import { putSetting } from '@/lib/admin/settings';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import type { AiModel, AiStoreSearchConfig } from '@/lib/types';

/** v0.31 models an admin can choose; Opus 5.5 is the default. */
export const AI_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const satisfies readonly AiModel[];
/** Defaults while `app_settings.ai_store_search` is absent: off, Opus 5.5, US, 10 per user and 50 per instance a day. */
export const DEFAULT_AI: AiStoreSearchConfig = { enabled: false, model: 'claude-opus-5-5', country: 'US', perUserDay: 10, perInstanceDay: 50 };
/** ISO 3166-1 alpha-2, as the web search tool's `user_location.country` takes it. */
export const COUNTRY = /^[A-Z]{2}$/;
export const MAX_PER_USER_DAY = 100;
export const MAX_PER_INSTANCE_DAY = 1000;

const nat = (v: unknown, max: number, d: number) => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : d);

/** `app_settings.ai_store_search`, re-validated on read (rows are data). */
export async function getAiConfig(db?: Db): Promise<AiStoreSearchConfig> {
  const [r] = await query<{ value: Partial<AiStoreSearchConfig> | null }>("select value from app_settings where key = 'ai_store_search'", [], db);
  const v = r?.value ?? {};
  return {
    enabled: v.enabled === true,
    model: AI_MODELS.find((m) => m === v.model) ?? DEFAULT_AI.model,
    country: typeof v.country === 'string' && COUNTRY.test(v.country) ? v.country : DEFAULT_AI.country,
    perUserDay: nat(v.perUserDay, MAX_PER_USER_DAY, DEFAULT_AI.perUserDay),
    perInstanceDay: nat(v.perInstanceDay, MAX_PER_INSTANCE_DAY, DEFAULT_AI.perInstanceDay),
  };
}

/** PUT /api/admin/ai (step-up on the route): stored and audited (`settings.ai_store_search`) in one transaction. */
export async function putAiConfig(actorId: string, ipPrefix: string, cfg: AiStoreSearchConfig): Promise<AiStoreSearchConfig> {
  await tx(async (c) => {
    await putSetting('ai_store_search', cfg, actorId, c);
    await audit({ action: 'settings.ai_store_search', actorId, ipPrefix, meta: { ...cfg } }, c);
  });
  return getAiConfig();
}
