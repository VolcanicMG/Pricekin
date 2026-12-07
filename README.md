# Pricekin

Self-hosted price tracker that shows, with visible math, whether a price is good, plus shared family/friend wishlists where members grab items anonymously. Closed by default: every page needs a session, registration is invite-only.

Design and rules: [`docs/teamup/pricekin.md`](docs/teamup/pricekin.md).

## Features

- **Track a link:** paste a product page; Pricekin checks its price in the background, keeps the history and scores the deal.
- **Manual entries:** for things Pricekin can't check (unsupported or blocked stores, in-store or local items, no link), add the item by hand with its store, link, notes and target, and enter the price whenever you see it. Same chart and deal math, over your own prices only. Private to you: manual data never enters the shared catalog. A tracked page that can't be fetched offers "Track this manually instead". No photo upload yet.
- **Watches and alerts:** a target price (or any drop) on a tracked product, with notifications and web push.
- **Wishlists and gifts:** family/friend groups, anonymous grabs, group gifts, occasions, a calendar and a shopping list with budgets. Owners can put their own price estimate on an item Pricekin doesn't track; givers see it as the owner's estimate.

## Dev quickstart

Needs Node ≥22, Docker, and `guard` (depguard) for installs.

```sh
cp .env.app.example .env.app       # app + worker env (DATABASE_URL as pricekin_app)
cp .env.db.example .env.db         # db container env (POSTGRES_PASSWORD, role passwords)
cp docker-compose.override.yml.example docker-compose.override.yml   # dev only: db on 127.0.0.1:5432
guard ci                           # never plain npm install
docker compose up -d db db-test    # db: app data, db-test: vitest (127.0.0.1:55432, `test` profile)
DATABASE_URL_MIGRATE=postgres://pricekin_migrate:...@127.0.0.1:5432/pricekin npm run migrate
# .env.app: DATABASE_URL host 127.0.0.1, APP_KEY or APP_KEY_FILE set, PRICEKIN_RUN_DIR=$PWD/.run
# (/run/pricekin isn't writable outside Docker). Next doesn't read .env.app itself, so export it:
set -a; . ./.env.app; set +a
npm run dev                        # and `npm run worker` in a second shell (same export)
```

Env is split so each container sees only its own secrets: `.env.app` (app + worker), `.env.db` (db); `DATABASE_URL_MIGRATE` is held only by the one-shot `migrate` service, interpolated from the root `.env`. Networks: `edge` (nginx, app; fixed subnet `EDGE_SUBNET`, default `172.31.250.0/24`, and Next listens only on the app's `APP_EDGE_IP`, default `172.31.250.10`, so nothing on the app's other networks can reach it; override both together if that range clashes, and run `docker compose down` once after upgrading so `edge` is recreated with the subnet), `app_db` / `worker_db` (internal), `app_out` / `worker_out` (egress); nginx can't reach db and the worker can't reach app. `pricekin_app` has `statement_timeout` 5s and `idle_in_transaction_session_timeout` 10s (the worker may `set local` longer).

Database roles: the `db` container's first boot runs `db/bootstrap.sql` as the superuser (extensions, roles `pricekin_migrate` / `pricekin_app`, default privileges) and sets the role passwords from `PRICEKIN_MIGRATE_DB_PASSWORD` and `PRICEKIN_APP_DB_PASSWORD`. Migrations then run as `pricekin_migrate`. The app connects as `pricekin_app` (`DATABASE_URL`), which has DML only, no DDL, and only INSERT/SELECT on `audit_log`. For a database the container didn't create, run `db/bootstrap.sql` once as a superuser and set the two passwords yourself.

esbuild's install script is left unapproved; approve it with `guard approve` only if a build needs it.

Checks: `npm run typecheck`, `npm run lint`, `npm test` (needs `db-test`), `npm run e2e`. Worker: `npm run worker`.

## Deploy

One box, Docker Compose: `db` (Postgres 17), `migrate` (one-shot), `app` (Next.js), `worker`, `nginx` (TLS, the only public entry).

1. **Prerequisites.** Linux host with Docker Engine + Compose v2, ports 80/443 free, a DNS name pointing at the box, `openssl`, and [`age`](https://age-encryption.org) for backups.
2. **App key** (encrypts secrets at rest; lose it and they're gone):
   ```sh
   mkdir -p secrets && openssl rand -base64 32 > secrets/app_key && chmod 600 secrets/app_key
   sudo chown 1000:1000 secrets/app_key   # the containers run as uid 1000 (node); skip if that's you
   ```
   Compose mounts it at `/run/secrets/app_key` for app and worker (`APP_KEY_FILE`). `secrets/` is gitignored.
3. **Env files.** Generate three different passwords (`openssl rand -hex 24`; hex needs no URL-escaping):
   ```sh
   cp .env.db.example .env.db     # POSTGRES_PASSWORD, PRICEKIN_MIGRATE_DB_PASSWORD, PRICEKIN_APP_DB_PASSWORD
   cp .env.app.example .env.app   # DATABASE_URL=postgres://pricekin_app:<PRICEKIN_APP_DB_PASSWORD>@db:5432/pricekin
                                  # APP_ORIGIN=https://prices.example.com ; leave APP_KEY / APP_KEY_FILE empty
   chmod 600 .env.db .env.app
   ```
   The role passwords are applied only on the db volume's first init (`db/init-roles.sh`); changing them later needs `alter role` too.
4. **Root `.env`** (compose interpolation only):
   ```sh
   cp .env.example .env   # APP_HOST=prices.example.com (APP_ORIGIN's hostname)
                          # DATABASE_URL_MIGRATE=postgres://pricekin_migrate:<PRICEKIN_MIGRATE_DB_PASSWORD>@db:5432/pricekin
   chmod 600 .env
   ```
5. **TLS certificate** into `deploy/certs/` (`fullchain.pem`, `privkey.pem`) before the first `up`: see [`deploy/README.md`](deploy/README.md).
6. **Start:**
   ```sh
   docker compose up -d --build
   ```
   `migrate` runs first; app and worker start only after it exits 0; nginx waits for app's healthcheck.
7. **First run.** While no user exists the app mints a setup token:
   ```sh
   docker compose logs app | grep 'setup token'
   docker compose exec app cat /run/pricekin/setup-token   # same token
   ```
   Open `https://prices.example.com/setup`, paste it and create the admin. A restart before setup mints a new token. Two-factor (TOTP) is optional by default; enrol it from Account, then require it for admins or everyone under Admin → Settings (recommended for admins). This first admin is the **owner**: always an admin, never suspended or deleted. Without two-factor, sensitive changes ask only for your password. To add people, Admin → Invites: each account invite has a password you set; send it separately from the link, and people type it on the sign-up form (10 wrong tries revoke the invite).
8. **Backups.** The dump holds emails, password hashes and grab identities: encrypt it, and never store it next to `secrets/app_key` (dump + key = everything).
   ```sh
   age-keygen -o ~/pricekin-backup.key    # once; keep this key offline. Prints the public key (age1...)
   docker compose exec -T db pg_dump -U postgres -d pricekin -Fc \
     | age -r age1yourpublickey > "pricekin-$(date +%F).dump.age"
   # restore into a fresh stack (after `migrate` has run):
   age -d -i ~/pricekin-backup.key pricekin-2026-01-01.dump.age \
     | docker compose exec -T db pg_restore -U postgres -d pricekin --clean --if-exists
   ```
   Back up `secrets/app_key` separately (e.g. a password manager).
9. **Upgrading:**
   ```sh
   git pull && docker compose up -d --build
   ```
   `migrate` applies new migrations automatically before app and worker restart. Take a backup first.
10. **Key rotation** (C3). Put the current key in `.env.app` as `APP_KEY_OLD=<contents of secrets/app_key>` (comma-separate several), write a new `secrets/app_key` as in step 2, then:
    ```sh
    docker compose up -d
    docker compose run --rm --no-deps app npx tsx --conditions=react-server scripts/rekey.ts
    ```
    Once rekey reports no leftovers you may clear `APP_KEY_OLD` and `up -d` again. **Retiring an old key forgets which emails belonged to deleted accounts under it, so those emails can register again** (security F6). Keep old keys in `APP_KEY_OLD` if that matters.

### Deploy on Podstead (GitHub Actions, one container)

Alternative to the Compose deploy: [Podstead](https://github.com/VolcanicMG/podstead) runs one container (web app + worker) with a linked Postgres, and a push to `main` builds, tests and redeploys it. Same pattern as keysmith: the workflow uploads the image with a short-lived GitHub OIDC token; no registry or deploy secret is stored.

1. **Trust (panel admin, once).** Admin → GitHub Deploys → add this repository (`.github/workflows/deploy.yml`, branch `main`, numeric repository ids from `gh api repos/<owner>/<repo> --jq '.id,.owner.id'`): mode **Server**, **allow linked databases**, limits at least the manifest's (`podstead.json`: 1 CPU, 1536 MiB, 2048 MiB disk; the container port range must include 3000). Protect `main`.
2. **Repository variable.** `gh variable set PODSTEAD_DEPLOY_URL --repo <owner>/<name> --body <the trust's deploy URL>`. Until it is set, pushes run the tests and build the image but upload nothing.
3. **Panel secrets** (Settings → Environment, as secrets; the manifest cannot carry secret-looking names). The server only exists after the first deploy, so that first deploy stops with `first_start_failed` (the container exits with a message naming the missing variable, no values). Set these and `APP_ORIGIN` (step 4), and check the port exposure (step 5), **before** re-running the workflow (Actions → Deploy to Podstead → Run workflow):
   - `APP_KEY`: `openssl rand -base64 32` (encrypts secrets at rest; lose it and they are gone).
   - `PRICEKIN_MIGRATE_DB_PASSWORD` and `PRICEKIN_APP_DB_PASSWORD`: two different values, `openssl rand -hex 24`. They are set on the database roles at every start.
4. **Env.** `APP_ORIGIN` = the server's public https URL (`https://pricekin.<base domain>` unless you set a domain), set in the panel (not in `podstead.json`, so the manifest stays domain-free).
5. **Network tab: check the app port shows PROXIED.** Podstead 0.63+ creates a GitHub-deployed server's port as PROXY when a domain or base-domain subdomain routes to it (CLOSED otherwise), and redeploys keep it. On an older Podstead it defaults to **Public** (0.0.0.0): set it to Proxy before the app first runs. Pricekin trusts `X-Real-IP` for rate limits and lockouts, so a public port lets anyone hit it directly with a forged `X-Real-IP` and get a fresh bucket per request.
6. **First run.** The linked Postgres gives the app `DATABASE_URL` as the database superuser. On every start `deploy/podstead/start.sh` uses it only to run `db/bootstrap.sql`, set the two role passwords and run migrations as `pricekin_migrate`; the web app and worker then run as `pricekin_app` with no superuser or migrate credentials in their environment. The setup token for the first admin is in the server's console log.

What this deploy does not have, against the Compose edge: no nginx `limit_req`/`limit_conn` (the app's own rate-limit buckets still apply), the request body cap is Podstead's, not 64 KB, and inbound `x-middleware-*` / `x-nextjs-*` headers are not stripped. Migrations run before Podstead's settle check, so if a deploy fails after migrating, the automatic rollback puts the previous image on the new schema: keep each migration compatible with the previous release, or fix a failed deploy forward. Key rotation (`APP_KEY_OLD`, `scripts/rekey.ts`) is not wired for this target yet. See `docs/teamup/pricekin.md` v0.25.

## Honest limits

- **Anonymity holds against other app users, not the server operator.** Anyone with database or host access can see who grabbed what. A second account needs an admin's approval, so an alt account needs the admin's help.
- **No self-hosted box stops a volumetric DDoS.** Put an upstream proxy (e.g. Cloudflare free tier) in front and enable the documented real-IP toggle.
- **Amazon is read only from its product pages, at most every 12 hours, and only while it serves them.** Pricekin reads `/dp/<ASIN>` pages on amazon.com, .ca, .co.uk, .com.au, .de, .fr, .it and .es (whichever matches the instance currency) like any other public page: robots.txt honoured, Pricekin's own user agent, no affiliate tag (it is stripped from every pasted link). It takes only the buy-box price; when the page is ambiguous (a price block and the buy-box data disagree, or the price is in another currency) it records no price rather than a wrong one. Any other Amazon link (search, cart, other Amazon stores) is saved but never checked. Amazon decides whether to answer automated requests: if it shows its robot check, Pricekin doesn't solve or retry around it; the listing is marked *blocked* ("Amazon showed a robot check") and Pricekin stops checking that page. Links on other sites that redirect into Amazon are never followed. Amazon's page layout changes without notice, so prices can stop until the reader is updated. Items and product pages keep a [camelcamelcamel](https://camelcamelcamel.com) link for Amazon's price history. Stores that answer 403/429 end up *blocked*. Page requests send standard `Accept`, `Accept-Language` and `Accept-Encoding` headers with Pricekin's own user agent, nothing browser-like; Walmart answers those (its price comes from the page's own `__NEXT_DATA__` item, matched to the `/ip/<id>`).
- **Pages Pricekin can't read are checked less, not forever.** A page over 2 MB (3 MB for Amazon) is marked *unsupported* after 3 failed checks; its tracker or an admin can press "Check again". A page without a readable schema.org Product (it may be a bot wall) keeps retrying with backoff, at most once a day.
- **Short and redirect links can't be tracked.** `amzn.to`, `bit.ly`, `google.com/url?…` and affiliate click-trackers are refused; paste the store's own product link. This applies to wishlist item links too. A tracked page that later redirects to a short link or an affiliate-tagged URL is marked gone. A store link becomes clickable only after its first successful price check, and stops being clickable once the listing is gone or blocked.
- **AI is optional and untested against live providers.** It only guesses wishlist item types (Admin → AI); it stays off until an admin configures a provider and turns it on.
- **A delivered push notification can't be recalled.** Deleting or un-grabbing later doesn't remove what a device already shows.
- **Single Next process + single worker.** Rate limits are in-memory; running more than one Next process needs a shared store.
- **Everyone behind one IP shares the edge rate limit.** nginx allows 10 requests/s per IP prefix with a burst of 100, so a household on one home connection can load pages together; a single scripted client from that IP gets the same allowance.
- **Deal verdicts start thin.** With under 30 days of history most verdicts are `unknown`; 90/365-day windows, fake-sale and seasonal checks switch on as data accumulates.
- **No email in v1.** Password resets are admin-issued links; emails are unverified.
- **A database dump contains emails, password hashes and grab identities.** Encrypt it (age) and keep it apart from `APP_KEY`.
