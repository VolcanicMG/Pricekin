import { deleteSecret, setSecret } from '@/lib/crypto/secrets';
import { notFoundUnless } from '@/lib/http/notFound';
import { route } from '@/lib/http/route';
import { body, obj, str } from '@/lib/http/validate';

// Only the AI and Brave Search keys are set by hand; the VAPID pair is managed by /api/admin/push.
const isAiKey = (n: string | undefined): n is 'ai_key' | 'brave_key' => n === 'ai_key' || n === 'brave_key';
const Put = obj({ value: str({ min: 1, max: 8192 }) });

export const PUT = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) => {
  const name = ctx.params.name;
  notFoundUnless(isAiKey(name));
  await setSecret(name, (await body(req, Put)).value, ctx.session.userId, { ipPrefix: ctx.ipPrefix });
});

export const DELETE = route({ auth: 'admin', rate: 'write', stepUp: true }, async (_req, ctx) => {
  const name = ctx.params.name;
  notFoundUnless(isAiKey(name));
  await deleteSecret(name, ctx.session.userId, { ipPrefix: ctx.ipPrefix });
});
