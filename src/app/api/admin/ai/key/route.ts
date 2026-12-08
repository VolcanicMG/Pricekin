import { deleteSecret, setSecret } from '@/lib/crypto/secrets';
import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';

const Put = obj({ value: str({ min: 1, max: 8192 }) });

/** v0.31: set or replace the Anthropic API key (`ai_key`, C1-C5: write-only, step-up, audited without the value). */
export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  await setSecret('ai_key', (await body(req, Put)).value.trim(), ctx.session.userId, { ipPrefix: ctx.ipPrefix });
});

/** v0.31: remove the key (AI store search stops working until a new one is set). */
export const DELETE = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  await deleteSecret('ai_key', ctx.session.userId, { ipPrefix: ctx.ipPrefix });
});
