import 'server-only';
import { getSession } from '@/lib/auth/session';
import type { AuthLevel, RouteCtx, RouteHandler, RouteOpts, Session } from '@/lib/types';
import { clientIp, ipPrefix } from './clientIp';
import { HttpError, toErrorResponse } from './errors';
import { take } from './rateLimit';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const STEP_UP_MS = 5 * 60 * 1000;

/** H5: `Origin` must equal `APP_ORIGIN` (never the Host header) and `x-pricekin: 1` must be set. */
function checkCsrf(req: Request): void {
  const origin = process.env.APP_ORIGIN;
  if (!origin || req.headers.get('origin') !== origin || req.headers.get('x-pricekin') !== '1') {
    throw new HttpError('csrf');
  }
}

/** H4d: a step-up within the last 5 minutes. For handlers that need step-up only on some inputs. */
export function stepUpFresh(session: Session): boolean {
  return !!session.stepUpAt && Date.now() - session.stepUpAt.getTime() < STEP_UP_MS;
}

/**
 * Auth gate per H1/H4d, v0.3 (admin 404 for non-admins, checked first so the surface stays hidden) and
 * v0.13 (`totp_enroll_required` while the TOTP policy covers an unenrolled user).
 */
function authorize(opts: RouteOpts, session: Session | null): Session | null {
  if (opts.auth === 'none' || opts.auth === 'setup') return session;
  if (!session) throw new HttpError('unauthenticated');
  if (opts.auth === 'admin' && session.role !== 'admin') throw new HttpError('not_found');
  if (session.totpPending && !opts.allowTotpPending) throw new HttpError('totp_enroll_required');
  if (opts.stepUp && !stepUpFresh(session)) {
    throw new HttpError('step_up_required');
  }
  return session;
}

/**
 * H1 route envelope; every exported handler under `src/app/api/**` goes through it.
 * Order: CSRF (every non-GET/HEAD/OPTIONS) → IP-prefix bucket → session → auth → tier bucket → handler.
 * JSON-able return values are serialized; a returned `Response` is copied so headers stay mutable.
 * Every response gets `Cache-Control: private, no-store` and no ETag/Last-Modified.
 * @param opts Auth level, rate tier, step-up, TOTP-enrollment allowance.
 * @param handler Receives the request and `{ session, params, ip, ipPrefix }`.
 * @returns A Next.js route handler.
 */
export function route<A extends AuthLevel>(
  opts: RouteOpts<A>,
  handler: RouteHandler<A>,
): (req: Request, ctx?: { params?: Promise<Record<string, string | string[]>> }) => Promise<Response> {
  return async (req, nextCtx) => {
    let res: Response;
    try {
      if (!SAFE_METHODS.has(req.method)) checkCsrf(req);
      const ip = clientIp(req);
      const prefix = ipPrefix(ip);
      take('ip', prefix);
      const session = authorize(opts, await getSession(req));
      take(opts.rate, session?.userId ?? prefix);
      const raw = (await nextCtx?.params) ?? {};
      const params = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v.join('/') : v]));
      const ctx = { session, params, ip, ipPrefix: prefix } as RouteCtx<A>;
      const out = await handler(req, ctx);
      res =
        out instanceof Response
          ? new Response(out.body, out)
          : out === undefined
            ? new Response(null, { status: 204 })
            : Response.json(out);
    } catch (err) {
      res = toErrorResponse(err);
    }
    res.headers.set('Cache-Control', 'private, no-store');
    res.headers.delete('ETag');
    res.headers.delete('Last-Modified');
    return res;
  };
}
