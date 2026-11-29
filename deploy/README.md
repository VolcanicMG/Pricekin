# deploy/

`nginx.conf.template` is the only thing that reaches the Next.js app (H6/H7). The official nginx image renders it at start (envsubst, `APP_HOST` only) into `/etc/nginx/nginx.conf`.

| Mount / env | Purpose |
|---|---|
| `./deploy/nginx.conf.template` → `/etc/nginx/templates/nginx.conf.template:ro` | the config |
| `./deploy/nginx.js` → `/etc/nginx/njs/pricekin.js:ro` | njs rule: any `x-middleware-*`/`x-nextjs-*`/`x-invoke-*` request header → 400 (nginx refuses to start without it) |
| `NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx`, `NGINX_ENVSUBST_FILTER=^APP_HOST$` | render it as the main config, substitute nothing else |
| `APP_HOST` | `APP_ORIGIN`'s hostname (no scheme or port), e.g. `prices.example.com` |
| `./deploy/certs` → `/etc/nginx/certs:ro` | `fullchain.pem` + `privkey.pem` |
| `./deploy/acme` → `/var/www/acme:ro` | ACME http-01 webroot |

## Deploying TLS

TLS terminates in this nginx. Don't put a local TLS proxy in front: every client would then share the proxy's IP, so rate limits and the (account, IP prefix) lockout would apply site-wide. If you must, use the commented local-proxy toggle in the template and read its warning first.

1. **First certificate.** nginx won't start without one, so issue it before the first `up`, while port 80 is free:
   ```sh
   certbot certonly --standalone -d prices.example.com \
     --config-dir ./deploy/letsencrypt
   cp -L ./deploy/letsencrypt/live/prices.example.com/{fullchain,privkey}.pem ./deploy/certs/
   chmod 600 ./deploy/certs/privkey.pem
   ```
2. **Renewal** (webroot, nginx stays up; cron or a systemd timer, daily):
   ```sh
   certbot renew --webroot -w ./deploy/acme --config-dir ./deploy/letsencrypt \
     --deploy-hook 'cp -L "$RENEWED_LINEAGE"/{fullchain,privkey}.pem ./deploy/certs/ && docker compose exec nginx nginx -s reload'
   ```
   For acme.sh, use `acme.sh --issue -w ./deploy/acme -d prices.example.com`, then `--install-cert --fullchain-file ./deploy/certs/fullchain.pem --key-file ./deploy/certs/privkey.pem --reloadcmd 'docker compose exec nginx nginx -s reload'`.

`:80` serves only `/.well-known/acme-challenge/` and 301s everything else to https. Unknown hosts get a 444 on `:80` and a rejected handshake on `:443`. HSTS (2 years, no preload) is on from the first https response, so get the certificate right before you point real traffic at it.

`deploy/.gitignore` keeps `certs/`, `acme/` and `letsencrypt/` out of git.
