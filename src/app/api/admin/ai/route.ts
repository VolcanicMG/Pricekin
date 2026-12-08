import { AI_MODELS, COUNTRY, getAiConfig, MAX_PER_INSTANCE_DAY, MAX_PER_USER_DAY, putAiConfig } from '@/lib/ai/config';
import { getSecret } from '@/lib/crypto/secrets';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, bool, int, obj, oneOf, str } from '@/lib/http/validate';
import type { AiAdminView } from '@/lib/types';

const Put = obj({
  enabled: bool(),
  model: oneOf(AI_MODELS),
  country: str({ min: 2, max: 2 }),
  perUserDay: int({ min: 0, max: MAX_PER_USER_DAY }),
  perInstanceDay: int({ min: 0, max: MAX_PER_INSTANCE_DAY }),
});

async function view(): Promise<AiAdminView> {
  const [u] = await query<{ n: string }>("select count(*) n from store_searches where created_at >= now() - interval '1 day'");
  return { ...(await getAiConfig()), keySet: (await getSecret('ai_key')) !== null, usedToday: Number(u!.n) };
}

/** v0.31 Admin → Integrations → AI store search: config, whether the key is set (never its value), lookups in the last day. */
export const GET = route({ auth: 'admin', rate: 'read' }, async () => view());

/** v0.31: AI config changes need step-up (H4d) and are audited (`settings.ai_store_search`). */
export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  const b = await body(req, Put);
  const country = b.country.toUpperCase();
  if (!COUNTRY.test(country)) throw new HttpError('bad_request', 400, 'country: expected a two-letter code like US');
  await putAiConfig(ctx.session.userId, ctx.ipPrefix, { ...b, country });
  return view();
});
