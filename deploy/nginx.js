// njs for deploy/nginx.conf.template (H7). Mounted at /etc/nginx/njs/pricekin.js.

const NEXT_INTERNAL = /^(x-middleware-|x-nextjs-|x-invoke-)/i;

/**
 * `js_set $bad_next_internal`: "1" when the request carries any Next-internal header name.
 * rawHeadersIn sees every name, duplicates and casing included.
 * @param {NginxHTTPRequest} r
 * @returns {string} "1" or ""
 */
function badNextInternal(r) {
  return r.rawHeadersIn.some((h) => NEXT_INTERNAL.test(h[0])) ? '1' : '';
}

const pricekin = { badNextInternal };
export default pricekin;
