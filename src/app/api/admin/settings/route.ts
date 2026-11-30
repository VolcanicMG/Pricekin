import { getSettings, patchSettings, REGISTRATION_MODES, TOTP_POLICIES } from '@/lib/admin/settings';
import { route } from '@/lib/http/route';
import { arr, body, obj, oneOf, opt, str } from '@/lib/http/validate';

const Patch = obj({
  registrationMode: opt(oneOf(REGISTRATION_MODES)),
  trustedRetailers: opt(arr(str({ min: 1, max: 253 }), { max: 50 })),
  totpPolicy: opt(oneOf(TOTP_POLICIES)),
});

export const GET = route({ auth: 'admin', rate: 'read' }, async () => getSettings());

export const PATCH = route({ auth: 'admin', rate: 'write', stepUp: true }, async (req, ctx) =>
  patchSettings(ctx.session.userId, ctx.ipPrefix, await body(req, Patch)),
);
