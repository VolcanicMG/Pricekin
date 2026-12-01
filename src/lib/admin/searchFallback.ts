import 'server-only';
import { audit } from '@/lib/audit/audit';
import { secretStatus } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { searxngHost } from '@/lib/ingest/searxngSource';
import { SEARCH_SETTINGS_KEY, searchConfig, searchSchedule, type SearchConfig } from '@/lib/ingest/searchPrice';
import type { SearchFallbackStatus } from '@/lib/types';
import { putSetting } from './settings';

/** GET /api/admin/search-fallback: source + limits, Brave key status only (C4), SearXNG health, usage and schedule. */
export async function searchFallbackStatus(): Promise<SearchFallbackStatus> {
  const cfg = await searchConfig();
  const braveKey = (await secretStatus()).find((s) => s.name === 'brave_key')!;
  const [u] = await query<{ month: string; used: number }>(
    `select to_char(now() at time zone 'UTC', 'YYYY-MM') as month, coalesce(sum(queries), 0)::int as used
       from search_usage where source = $1 and day >= date_trunc('month', now() at time zone 'UTC')::date`,
    [cfg.source],
  );
  const [h] = await query<{ ok_at: Date | null; error: string | null; error_at: Date | null }>("select ok_at, error, error_at from search_health where source = 'searxng'");
  return {
    ...cfg, braveKey,
    searxng: { host: searxngHost(), okAt: h?.ok_at?.toISOString() ?? null, error: h?.error ?? null, errorAt: h?.error_at?.toISOString() ?? null },
    month: u!.month, usedThisMonth: u!.used, ...(await searchSchedule(cfg)),
  };
}

/** PUT /api/admin/search-fallback: source and limits (never an endpoint: SEARXNG_URL is operator env only), audited. */
export async function setSearchFallback(actorId: string, ipPrefix: string, cfg: SearchConfig): Promise<SearchFallbackStatus> {
  await tx(async (c) => {
    await putSetting(SEARCH_SETTINGS_KEY, cfg, actorId, c);
    await audit({ action: 'settings.search_fallback', actorId, ipPrefix, meta: { ...cfg } }, c);
  });
  return searchFallbackStatus();
}
