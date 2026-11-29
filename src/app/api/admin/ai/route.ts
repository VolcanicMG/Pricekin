import { AI_PROVIDERS, getAiConfig, MODEL_ID, putAiConfig } from '@/lib/ai/config';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { body, int, nullable, obj, oneOf, str } from '@/lib/http/validate';

const Put = obj({
  provider: nullable(oneOf(AI_PROVIDERS)),
  model: nullable(str({ min: 1, max: 100 })),
  dailyPerUser: int({ min: 0, max: 10_000 }),
  dailyGlobal: int({ min: 0, max: 1_000_000 }),
});

export const GET = route({ auth: 'admin', rate: 'read', stepUp: true }, async () => getAiConfig());

export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  const b = await body(req, Put);
  if (b.model !== null && !MODEL_ID.test(b.model)) throw new HttpError('bad_request', 400, 'model: invalid id');
  return putAiConfig(ctx.session.userId, ctx.ipPrefix, b);
});
