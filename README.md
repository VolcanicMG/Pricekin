# Pricekin

Self-hosted price tracker that shows, with visible math, whether a price is good, plus shared family/friend wishlists where members grab items anonymously. Closed by default: every page needs a session, registration is invite-only.

Design and rules: [`docs/teamup/pricekin.md`](docs/teamup/pricekin.md).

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

Web product search and search prices (SearXNG) natively: `docker compose --profile search up -d searxng` (the override publishes `127.0.0.1:8888`), `cp .env.search.example .env.search` with `SEARXNG_URL=http://127.0.0.1:8888`, and export it in both the app's and the worker's shell too (`set -a; . ./.env.search; set +a`).

Env is split so each container sees only its own secrets: `.env.app` (app + worker), `.env.search` (app + worker: `SEARXNG_URL`, `SEARXNG_TOKEN`), `.env.db` (db); `DATABASE_URL_MIGRATE` is held only by the one-shot `migrate` service, interpolated from the root `.env`. Networks: `edge` (nginx, app; fixed subnet `EDGE_SUBNET`, default `172.31.250.0/24`, and Next listens only on the app's `APP_EDGE_IP`, default `172.31.250.10`, so nothing on the app's other networks can reach it; override both together if that range clashes, and run `docker compose down` once after upgrading so `edge` is recreated with the subnet), `app_db` / `worker_db` (internal), `app_out` / `worker_out` (egress), `search_net` (internal: app and worker ↔ searxng only), `searxng_out` (searxng's own egress); nginx can't reach db, the worker can't reach app, and searxng reaches nothing of Pricekin's. `pricekin_app` has `statement_timeout` 5s and `idle_in_transaction_session_timeout` 10s (the worker may `set local` longer).

Database roles: the `db` container's first boot runs `db/bootstrap.sql` as the superuser (extensions, roles `pricekin_migrate` / `pricekin_app`, default privileges) and sets the role passwords from `PRICEKIN_MIGRATE_DB_PASSWORD` and `PRICEKIN_APP_DB_PASSWORD`. Migrations then run as `pricekin_migrate`. The app connects as `pricekin_app` (`DATABASE_URL`), which has DML only, no DDL, and only INSERT/SELECT on `audit_log`. For a database the container didn't create, run `db/bootstrap.sql` once as a superuser and set the two passwords yourself.

esbuild's install script is left unapproved; approve it with `guard approve` only if a build needs it.

Checks: `npm run typecheck`, `npm run lint`, `npm test` (needs `db-test`), `npm run e2e`. Worker: `npm run worker`.

## Deploy

One box, Docker Compose: `db` (Postgres 17), `migrate` (one-shot), `app` (Next.js), `worker`, `nginx` (TLS, the only public entry), plus the optional `searxng` (experimental search price fallback, internal only) behind the `search` profile: `docker compose --profile search up -d`. Web product search uses the same service from the app once `SEARXNG_URL` is set in `.env.search` (e.g. `http://searxng:8080` for the bundled one). Search prices are **off until an admin picks a source** in Admin → Integrations, because search snippets rarely contain prices (see Honest limits). SearXNG needs no setup when you do enable it: its config is committed (`deploy/searxng/settings.yml`), it runs as its own non-root user, and a fresh secret key is generated on every boot (memory only). To run SearXNG on another server instead, see [Split deploy](#split-deploy-eg-podstead).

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
   `migrate` runs first; app and worker start only after it exits 0; with the `search` profile the worker also waits for `searxng`'s healthcheck (if SearXNG is absent or fails, page checks still run; only search prices pause, and Admin → Integrations shows it); nginx waits for app's healthcheck.
7. **First run.** While no user exists the app mints a setup token:
   ```sh
   docker compose logs app | grep 'setup token'
   docker compose exec app cat /run/pricekin/setup-token   # same token
   ```
   Open `https://prices.example.com/setup`, paste it and create the admin. A restart before setup mints a new token. Two-factor (TOTP) is optional by default; enrol it from Account, then require it for admins or everyone under Admin → Settings (recommended for admins).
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

### Split deploy (e.g. Podstead)

Pricekin and SearXNG can run as separate servers. Nothing in Admin changes: the target is operator env only.

- **SearXNG server:** copy `deploy/searxng/` (`compose.yml`, `settings.yml`, `entrypoint.sh`) and run
  ```sh
  SEARXNG_PUBLISH=10.0.0.20:8888 docker compose -f compose.yml up -d   # a private/LAN address, never 0.0.0.0 on a public box
  ```
  It generates a fresh secret key on every boot; nothing else to set. **With the limiter off it is an open proxy for anyone who can reach it**: listen only on a private network, or firewall the port so only the Pricekin server's address gets in.
- **Pricekin server:** in `.env.search` (app + worker; `cp .env.search.example .env.search`)
  ```sh
  SEARXNG_URL=http://10.0.0.20:8888   # http(s), no credentials/query; may be a private or LAN address
  SEARXNG_TOKEN=                      # optional: sent as "Authorization: Bearer <token>" on every SearXNG request
  ```
  and start the stack without the `search` profile (plain `docker compose up -d`). With a token, use `https://` or an IP-literal `SEARXNG_URL`, so a spoofed DNS answer can't collect it. The SearXNG client (worker for search prices, app for web product search) is the only private-network exception: it connects solely to that exact host and port (re-checked on every connection), only to global or LAN/loopback addresses (never link-local/metadata, unspecified or v4-embedding IPv6), follows no redirects, uses only `/search` and `/healthz`, 10 s and 1 MB per call.
- **Can't keep the network private?** Put a reverse proxy in front of SearXNG that requires the token, for example nginx:
  ```nginx
  location / {
    if ($http_authorization != "Bearer <SEARXNG_TOKEN>") { return 403; }
    proxy_pass http://127.0.0.1:8888;
  }
  ```

## Honest limits

- **Anonymity holds against other app users, not the server operator.** Anyone with database or host access can see who grabbed what. A second account needs an admin's approval, so an alt account needs the admin's help.
- **No self-hosted box stops a volumetric DDoS.** Put an upstream proxy (e.g. Cloudflare free tier) in front and enable the documented real-IP toggle.
- **Amazon is read only from its product pages, at most every 12 hours, and only while it serves them.** Pricekin reads `/dp/<ASIN>` pages on amazon.com, .ca, .co.uk, .com.au, .de, .fr, .it and .es (whichever matches the instance currency) like any other public page: robots.txt honoured, Pricekin's own user agent, no affiliate tag (it is stripped from every pasted link). It takes only the buy-box price; when the page is ambiguous (a price block and the buy-box data disagree, or the price is in another currency) it records no price rather than a wrong one. Any other Amazon link (search, cart, other Amazon stores) is saved but never checked. Amazon decides whether to answer automated requests: if it shows its robot check, Pricekin doesn't solve or retry around it; the listing is marked *blocked* ("Amazon showed a robot check"), web and AI searches skip that Amazon store for 12 hours, and search prices take over. Links on other sites that redirect into Amazon are never followed. Amazon's page layout changes without notice, so prices can stop until the reader is updated. Items and product pages keep a [camelcamelcamel](https://camelcamelcamel.com) link for Amazon's price history. Stores that answer 403/429 end up *blocked*. Page requests send standard `Accept`, `Accept-Language` and `Accept-Encoding` headers with Pricekin's own user agent, nothing browser-like; Walmart answers those (its price comes from the page's own `__NEXT_DATA__` item, matched to the `/ip/<id>`).
- **Search prices are a fallback: they lag and don't cover everything.** For stores that block page checks (Walmart, Best Buy, Target, Costco, Home Depot, Amazon and others), the worker looks the listing up in search results (`site:<store> "<product title>"`, so the title and the store's domain go to the search engines) and keeps a price only from the result whose URL is that exact product page, never from another result. Those prices are marked "via search · may lag". Admin → Integrations picks the source:
  - **Off (default).** Experimental: snippets rarely contain prices (below).
  - **SearXNG (bundled, `search` profile):** a self-hosted metasearch service that queries Google, Bing and DuckDuckGo. **It scrapes those engines, which their terms prohibit**, and they rate-limit or CAPTCHA it; SearXNG then suspends that engine for a while, and coverage drops. A live check on 2026-12-01 (16 products across Walmart, Target, Best Buy and Amazon, from one home IP) found Google refusing access from the first query and DuckDuckGo answering with a CAPTCHA from the fourth, so only Bing answered; 9 of 16 searches returned the product's own page, and none of those snippets carried a price. Expect few or no SearXNG prices until upstream engines cooperate; Brave's API is the more dependable source. Budget: 500 searches/day by default, at least 8 s apart.
  - **Brave Search API (optional):** an official API key (Admin → Integrations); 900 queries/month by default (inside Brave's included $5 credit), spread evenly over the month.
  - Listings for an occasion in the next 30 days, with a target price, or whose search price changed in the last week are searched daily; the rest every 4 days on Brave, daily on SearXNG while the budget lasts.
  - Search engines re-crawl on their own schedule, many snippets carry no price or several, and some products never show up. Pricekin never works around a store's bot wall (Amazon's robot check included).
- **Pages Pricekin can't read are checked less, not forever.** A page over 2 MB (3 MB for Amazon) is marked *unsupported* after 3 failed checks; its tracker or an admin can press "Check again". A page without a readable schema.org Product (it may be a bot wall) keeps retrying with backoff, at most once a day.
- **Short and redirect links can't be tracked.** `amzn.to`, `bit.ly`, `google.com/url?…` and affiliate click-trackers are refused; paste the store's own product link. This applies to wishlist item links too. A tracked page that later redirects to a short link or an affiliate-tagged URL is marked gone. A store link becomes clickable only after its first successful price check, and stops being clickable once the listing is gone or blocked.
- **Web product search finds pages, not prices.** With SearXNG configured (`SEARXNG_URL` in `.env.search`; Admin → Integrations → Search prices → "Web product search", on by default), Search and "Find a store link" add "On the web" results, without AI. The search text (or the item's title) goes to Google, Bing and DuckDuckGo through SearXNG, with the same terms caveat and rate-limiting as search prices; when engines refuse, the section says so. Pricekin then checks up to 6 of the found product pages itself for a verified price and image (Amazon `/dp/` pages included), and stores that block checks (Target, Best Buy, Costco, Home Depot, Lowe's, or any your listings show as blocked) appear without a price. An unchecked result links only to a URL rebuilt from its product id on amazon.com (.ca, .co.uk, .com.au), walmart.com, target.com or bestbuy.com, never the search URL, and only those can be saved to a wishlist; anything else is plain text. Review and editorial sites are skipped. Each web search counts against SearXNG's daily budget (background search prices stop at 80 % of it) and each person gets a daily share (25 % of it, at least 20). The app holds `SEARXNG_TOKEN` too.
- **Compare stores matches identity, not just titles.** With web search on, a product page (and a wishlist item linked to a product) offers "Compare stores": on click only, up to 2 SearXNG queries (the barcode in quotes when a page gave one, else brand + model + the title's first words; only the product's title and identifiers are sent), up to 6 store pages checked, stores you already track left out. A page counts as the same product only on an equal barcode (GTIN, check digit verified; placeholder and store-internal barcodes ignored) or the same brand + part number (Exact), or the same brand plus a shared model number such as `WH-1000XM5` or `21371` (Likely; sizes like `6qt`, `40oz`, `1000 Piece` and years never count; two different barcodes mean different variants); anything else is listed apart as "Other results" and can't be added. "Add this store" re-checks the page and attaches it to that product as a tracked listing (your tracking cap applies; it never merges two products). A store you add this way stays private to you (and anyone who tracks the same page) unless an admin trusts that retailer (a matching barcode doesn't count: anyone can copy it), so a planted page can't reach other people's views or price alerts. Barcodes from arbitrary pages are kept per listing and never merge products or change the product's details; only admin-trusted retailers' pages do. Queries count against the same budgets as web search.
- **AI discovery is optional and untested against live providers.** It stays off until an admin configures a provider.
- **A delivered push notification can't be recalled.** Deleting or un-grabbing later doesn't remove what a device already shows.
- **Single Next process + single worker.** Rate limits are in-memory; running more than one Next process needs a shared store.
- **Everyone behind one IP shares the edge rate limit.** nginx allows 10 requests/s per IP prefix with a burst of 100, so a household on one home connection can load pages together; a single scripted client from that IP gets the same allowance.
- **Deal verdicts start thin.** With under 30 days of history most verdicts are `unknown`; 90/365-day windows, fake-sale and seasonal checks switch on as data accumulates.
- **No email in v1.** Password resets are admin-issued links; emails are unverified.
- **A database dump contains emails, password hashes and grab identities.** Encrypt it (age) and keep it apart from `APP_KEY`.
