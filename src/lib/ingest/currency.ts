import 'server-only';
import { query } from '@/lib/db';

let cache: { value: string; at: number } | null = null;

/** The instance currency (`app_settings.currency`, default USD), cached for a minute. */
export async function instanceCurrency(): Promise<string> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  const [r] = await query<{ value: unknown }>("select value from app_settings where key = 'currency'");
  const v = typeof r?.value === 'string' && /^[A-Za-z]{3}$/.test(r.value) ? r.value.toUpperCase() : 'USD';
  cache = { value: v, at: Date.now() };
  return v;
}
