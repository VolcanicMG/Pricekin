# Pricekin — team contract (v0.17)

Owner: `pricekin-lead`. Roles never edit this file; ask the lead. Changes are committed on `main` and announced to every role. Rule IDs (A/C/H/S/N/R) are what reviewers cite.

## Product
Pricekin tracks prices and says, with visible math, whether a price is good. Search is rule-parsed + embedding-matched; an LLM is an optional, admin-connected query rewriter that never ranks and never sees product data. Families/friends share wishlists; members grab items anonymously; the owner never learns who or whether anything was grabbed unless a grabber accepts a reveal request. **Self-hosted, public-internet-facing: secure by default, closed by default.**

## Stack (fixed)
- Next.js (App Router, TypeScript): UI + route handlers. **No server actions** (lint-banned, H1).
- Postgres 17 + pgvector. Raw SQL via `pg`, no ORM. Plain SQL migrations `db/migrations/NNN_name.sql`, applied by `scripts/migrate.ts` as role `pricekin_migrate`; the app connects as `pricekin_app` (no DDL).
- Worker: `worker/index.ts`, plain Node process; generic `jobs` queue (`FOR UPDATE SKIP LOCKED`) + listing checks.
- Embeddings: `all-MiniLM-L6-v2` (384-dim) via transformers.js in a `worker_threads` pool; model vendored at build, sha256-verified, no runtime download. Fallback if this proves painful: `pg_trgm` + full-text behind the same `search()` signature.
- Edge: nginx container (`deploy/nginx.conf`) is the only thing that reaches Next.js. Debian-slim Node images, base images pinned by digest.
- One currency per instance (`app_settings.currency`, default USD). Money = integer cents. Times = `timestamptz` UTC; users have `tz`.
- Tests: vitest (real test DB via `globalSetup`), Playwright + axe e2e, k6 load (qa).
- Deploy model: **single Next process + single worker** (in-memory rate limits assume this; documented).

## Ownership (disjoint; leaving your paths shows as gitreach drift)
| Role | Owns |
|---|---|
| lead | `docs/**`, `db/**`, `scripts/migrate.ts`, `src/lib/db.ts`, `src/lib/types.ts`, `worker/registry.ts`, root config (`package.json`, lockfile, `tsconfig.json`, `next.config.*`, `eslint.config.*`, `Dockerfile`, `docker-compose.yml`, `.env.example`), `README.md`, `CLAUDE.md` |
| platform | `src/instrumentation.ts` (boot hook), `src/lib/auth/**`, `src/lib/crypto/**`, `src/lib/http/**` (route envelope, rate limits, CSRF, client IP, validation, errors, safeHref), `src/lib/net/**` (safeFetch), `src/lib/admin/**`, `src/lib/ai/**`, `src/lib/audit/**`, `src/proxy.ts` (Next 16's renamed middleware), `src/app/api/{auth,admin,setup,invites,me}/**`, `scripts/{unlock,reset-totp,rekey,reset-password}.ts`, `deploy/**` |
| catalog | `worker/**` (except `registry.ts`), `src/lib/{ingest,search,deals,embed,images,savedSearch}/**`, `src/app/api/{track,listings,products,search,images,saved-searches}/**`, `docs/deal-score.md` (content; lead commits) |
| wishlist | `src/lib/{wishlist,alerts,notify}/**`, `src/app/api/{groups,items,grabs,reveals,occasions,notifications,watches}/**` |
| web | `src/app/**` except `src/app/api/**` (all pages incl. setup, admin, account), `src/components/**`, `src/styles/**`, `public/**` |
| qa | `tests/**`, `e2e/**`, `load/**`, `vitest.config.ts`, `playwright.config.ts` |

- **Tests:** colocated `src/**/*.test.ts` belong to the owning domain (unit/integration). qa owns cross-domain + invariant suites (A*, H1), e2e, load.
- **`types.ts`** holds only cross-domain contracts, DTOs and the error enum — frozen at launch. Domain-internal types stay in the domain. Additions: message the lead with exact TS; the lead batches them into `main`.
- **Worker jobs:** each domain exports handlers from its own `src/lib/<domain>/jobs.ts` (`{ [kind]: (payload) => Promise<void> }`); `worker/registry.ts` (lead) imports them. catalog owns the loop.

## Day-0 scaffold (lead commits on `main` before launch)
Frozen signatures with minimal working bodies so every domain starts at once: `route()` (session lookup, auth check, JSON errors; rate/CSRF stubs), `getSession()`, `requireSession()` (server-component helper), `validate.ts` skeleton, `db.ts`, `types.ts` (all DTOs + errors below), `001_init.sql`, `worker/registry.ts`, vitest `globalSetup`, compose (pgvector, nginx), eslint rules (no `'use server'`, no `dangerouslySetInnerHTML`, no `process.env.APP_KEY*` outside `src/lib/crypto`). platform then hardens the bodies; signatures change only through the lead.

## Schema (`db/migrations/001_init.sql`, lead)
```
-- platform
users(id uuid pk, email citext unique, display_name text, password_hash text,
      role text,              -- 'admin'|'member'
      status text,            -- 'active'|'pending'|'suspended'
      tz text default 'UTC',
      totp_secret_enc bytea null, totp_enabled bool default false, totp_last_step bigint null,
      recovery_codes_hash bytea[] null,
      created_at, password_changed_at)
sessions(token_hash bytea pk, user_id fk, created_at, last_seen_at, expires_at,
         step_up_at timestamptz null, totp_pending bool default false, ip_prefix text, ua text)
login_throttle(key text pk,   -- 'ai:<userId>|<ipPrefix>' (hard lock) or 'a:<userId>' (delay only)
               fails int, locked_until timestamptz null, updated_at)     -- worker sweeps rows idle >24h
invites(token_hash bytea pk, kind text,  -- 'account'|'group'
        group_id fk null, created_by fk, email citext null,
        max_uses int check (max_uses between 1 and 25), uses int default 0,
        expires_at check (expires_at <= created_at + 14 days), created_at, revoked_at null)
app_settings(key text pk, value jsonb, updated_by fk, updated_at)
app_secrets(name text pk, envelope bytea, aad_context text, updated_by fk, updated_at)
audit_log(id bigserial pk, at, actor_id fk null, ip_prefix text null, action text, target text, meta jsonb)
          -- pricekin_app: INSERT, SELECT only; mirrored to stdout as JSON lines
ai_usage(user_id fk, day date, calls int, pk(user_id, day))
jobs(id bigserial pk, kind text, payload jsonb, run_at, attempts int default 0,
     locked_at null, last_error text null)

-- catalog
products(id uuid pk, title, brand, category, gtin text null, model text null,
         unit_qty numeric null, unit_kind text null, image_id uuid null,
         embedding vector(384) null, created_at)
product_images(id uuid pk, bytes bytea, content_type text, width int, height int, sha256 bytea unique, created_at)
listings(id uuid pk, product_id fk, retailer text, url text, external_id text null,
         had_affiliate_tag bool default false, status text,  -- 'ok'|'blocked'|'gone'|'error'
         fail_count int, last_checked_at, next_check_at, created_by fk, created_at,
         unique(retailer, url))
listing_trackers(listing_id fk, user_id fk, created_at, pk(listing_id, user_id))  -- per-user caps + "my tracked"
price_points(listing_id fk, observed_at, price_cents int, in_stock bool,
             list_price_cents int null, pk(listing_id, observed_at))

-- wishlist
watches(user_id fk, product_id fk, target_price_cents int null, last_alert_at null,
        last_alert_cents int null, created_at, pk(user_id, product_id))
groups(id uuid pk, name, created_by fk, created_at)
group_members(group_id fk, user_id fk, role text, joined_at, pk(group_id, user_id))  -- 'admin'|'member'
occasions(id uuid pk, owner_id fk, name text, on_date date, recurs text null,  -- 'yearly'|null
          created_at)
items(id uuid pk, owner_id fk, product_id fk null, title, url text null, notes text, priority smallint,
      occasion_id fk null, mode text,           -- 'solo'|'group' — immutable after create
      target_cents int null,                    -- group gifts: optional goal
      status text,                              -- 'active'|'past'|'removed'  (soft delete only)
      created_at, past_at null)                 -- NO updated_at a grab could touch
item_groups(item_id fk, group_id fk, pk(item_id, group_id))
grabs(id uuid pk, item_id fk, user_id fk, state text,  -- 'reserved'|'bought'
      amount_cents int null, note text, created_at, updated_at, unique(item_id, user_id))
reveal_requests(id uuid pk, item_id fk, created_at)                      -- ≤1 per item per 30 d
reveal_answers(request_id fk, user_id fk, answer text, display_name_snapshot text null,
               answered_at, pk(request_id, user_id))                    -- no FK to grabs (survives un-grab)
notifications(id uuid pk, user_id fk, kind text, payload jsonb, created_at, read_at null)
push_subscriptions(id uuid pk, user_id fk, endpoint text unique, keys jsonb, created_at)  -- N1
```

## Access model (closed by default)
- **First run:** while `users` is empty, each boot generates a 32-byte `SETUP_TOKEN`, prints it to the log and writes `/run/pricekin/setup-token` (0600). All signup/login return 404 until setup completes. `/api/setup` compares in constant time and creates the admin in one transaction under `pg_advisory_xact_lock` with a re-check that `users` is empty; the token dies on use. The first admin gets a `totp_pending` session that can only enroll TOTP.
- **Registration:** `invite_only` (default; account invite from an admin) or `approval` (signup → `pending`; ≤50 pending, expire after 7 d). No open mode. Pending/suspended users never get a session.
- **Group invites:** an existing user joins immediately; a new person can sign up from the link but the account is `pending` until an admin approves it (approval UI shows which group invite and who minted it). Only group admins mint them; single-use by default; revoked when the creator is suspended or leaves. Every join posts "X joined" to all members; the member list with join dates is always visible.
- **Everything requires a session**, search and product pages included. (`public_browse` is deferred.)
- **Admins:** TOTP is mandatory (403 `totp_required` on every admin route until enrolled; admins can't disable it). Admins manage users (approve, suspend → kills sessions + revokes their invites, role, issue password-reset link), invites, registration mode, integrations, AI, audit log.
- **No email in v1:** password reset = admin-issued single-use link (`scripts/reset-password.ts` as the CLI fallback). Approval UI marks emails "unverified".

## Secrets at rest (C-rules; `src/lib/crypto/secrets.ts`, mirrors podstead `panel/src/lib/auth/secrets.js`)
- **C1.** AES-256-GCM, envelope `0x01 | keyId=sha256(key)[0] | iv(12) | tag(16) | ct`, fresh random IV. **AAD = `aad_context`**: the secret's name, plus for `ai_key` the provider and base-URL origin (changing either forces re-entry of the key, so a hijacked admin can't redirect it).
- **C2.** `APP_KEY` (32 bytes base64), from `APP_KEY_FILE` (Docker secret, preferred) or env; never in DB, logs, dumps, responses or `next.config`. Missing, wrong length, or any malformed `APP_KEY_OLD` entry → **refuses to boot**. Subkeys via HKDF-SHA256 (`pricekin/secrets/v1`, `pricekin/hmac/v1`); the raw key is never used directly. `secrets.ts` starts with `import 'server-only'`.
- **C3.** Rotation: `APP_KEY_OLD` decrypt-only ring; `scripts/rekey.ts` re-seals `app_secrets` + `users.totp_secret_enc` in one transaction, verifies all rows, reports leftovers.
- **C4.** Write-only API: set/replace/delete; reads return `{ name, configured, source: 'db'|'env'|null, updatedAt }` only. Plaintext exists only in-process at the call site (`getSecret`), never logged or returned, redacted from errors and audit.
- **C5.** Secret changes require step-up and are audited (no value).
- **C6.** Env fallback (`BESTBUY_API_KEY`, `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `AI_API_KEY`); the UI shows "set via environment".

## AI connection (platform `src/lib/ai/**`; catalog calls `rewriteQuery`)
- Admin → AI: provider `anthropic` (fixed URL) or `openai-compatible` (base URL + model; covers LM Studio, Ollama, OpenAI). Model is admin-configured (no hardcoded ID). "Test connection" runs server-side and returns ok/error only.
- The base URL is the only outbound target allowed to be private/loopback, but **never** link-local/metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`) and never with credentials in the URL. Calls: `redirect:'error'`, 10 s, 256 KB cap.
- `rewriteQuery(q, userId) → ParsedQuery | null`. Input is **only** the user's `q` (≤200 chars) + a fixed system prompt — no product data, page content, other users' data or config. `max_tokens` ≤256. Output validated: `terms` ≤10×40 chars, `specs` ≤8 keys×40, `category` from an enum, cents integers 0..1e9; invalid → null → rule parser. Used only as parameterized SQL values. Never ranks, never rendered as HTML.
- Caps: per-user daily (default 30) + global daily, in `ai_usage`; rejections count.

## Hardening (H-rules; platform builds, security + qa verify)
- **H1 Route envelope.** Every handler is `route({ auth:'user'|'admin'|'setup', rate:<tier>, csrf:boolean, stepUp?:boolean }, handler)`. Server actions banned by lint. A qa test enumerates **every** `route.ts`/metadata route under `src/app/**` and fails on any unwrapped export or any `'use server'`. GET handlers are side-effect free. Page auth is enforced by `requireSession()` in server layouts, **never only in middleware**.
- **H2 Rate tiers** (token bucket in-process, keyed by user id when signed in, else IP prefix /64 v6, /32 v4): `auth` 10/5 min; `read` 120/min; `write` 30/min; `expensive` (track, AI, invites, reveals) 20/h + daily caps in DB. 429 + `Retry-After`. nginx `limit_req` is the first line, keyed on the same prefix. `// ponytail: in-memory buckets, single process; move to Postgres/Redis if we ever run >1 Next process.`
- **H3 Login.** `scrypt(N=2^17, r=8, p=1, maxmem=256 MiB)`, versioned string, 16-byte salt. Rate/lockout checks run **before** hashing. Process-wide semaphore: ≤2 concurrent hashes, queue ≤16, else immediate 503 + `Retry-After` (decoy included). `UV_THREADPOOL_SIZE=8`. Generic errors, constant-time compare, decoy hash for unknown/suspended accounts. Password ≥12 chars + bundled common-password list.
- **H3b Lockout can't be weaponized.** Hard lock is keyed (account, IP prefix): ≥5 fails → 15 min, doubling, cap 24 h. Account-wide failures only add delay (cap 30 s), never a hard lock. TOTP and step-up failures count. `scripts/unlock.ts <email>`. Lockouts audited with IP prefix.
- **H4 Sessions.** 32-byte token, sha256-hashed; cookie `__Host-pk_session; HttpOnly; Secure; SameSite=Lax; Path=/`. Idle 7 d, absolute 30 d; `last_seen_at` written ≤1×/5 min. Rotated on login/privilege change; all revoked on password/TOTP change and suspend. `getSession` re-checks `status='active'` and `password_changed_at < created_at`. Logout is POST. Users can list/revoke their sessions.
- **H4c TOTP.** Hand-rolled RFC 6238 on `node:crypto`; replay blocked via `totp_last_step`; 10 single-use recovery codes (hashed); enrollment shows otpauth URI + secret text (QR optional). `scripts/reset-totp.ts <email>` (audited).
- **H4d Step-up** (password + TOTP within 5 min, `sessions.step_up_at`) for: secrets, AI config, role change, suspend/reject/reactivate (approving a pending sign-up needs none, v0.17), registration mode, admin invites, password change, TOTP changes, push key rotation (turning push on or off needs none, v0.18).
- **H5 CSRF.** Mutations require `Origin` == `APP_ORIGIN` (env; never the request Host) **and** header `x-pricekin: 1`.
- **H6 Client IP.** nginx overwrites `X-Real-IP $remote_addr` and never forwards client XFF; optional documented toggle for an upstream CDN (`set_real_ip_from <CDN ranges>` + `real_ip_header CF-Connecting-IP`). The app reads only `X-Real-IP`, which is safe because the Next port is reachable only from nginx (tested). v0.21: the app also sits on `app_db`, `app_out` and `search_net`, so Next binds only its fixed `edge` address (`next start -H ${APP_EDGE_IP}`, static IP in `EDGE_SUBNET`), never `0.0.0.0`; db, worker and searxng can't reach :3000.
- **H7 Edge (nginx).** `limit_req` + `limit_conn` per IP prefix; `client_max_body_size 64k`; header/body/send timeouts 10 s; `keepalive_timeout 15s`; `server_tokens off`; strips inbound `x-middleware-*`, `x-nextjs-*`, `x-invoke-*`, `X-Forwarded-Host`; sets `Host` from `APP_ORIGIN`; unknown `server_name` → `default_server` returning 444; access-log format excludes query strings. **Honest limit:** no self-hosted box stops a volumetric network DDoS; docs recommend an upstream proxy (e.g. Cloudflare free tier) using the H6 toggle.
- **H8 Headers.** `src/proxy.ts` (Next 16 middleware) sets only headers + per-request nonce (pages are dynamic; no SSG/ISR). CSP: `script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. HSTS, `nosniff`, `Referrer-Policy: same-origin`, minimal `Permissions-Policy`. No CORS headers ever. All `/api/**` and authed responses: `Cache-Control: private, no-store`, no ETag/Last-Modified.
- **H9 Errors.** Typed codes (below); unexpected → log + generic `internal`. Authz failures on items/groups/occasions/reveals are always **404**, never 403.
- **H10 Input.** Every route validates at the boundary (`src/lib/http/validate.ts`, no schema dep), caps every string, rejects unknown fields. Every stored URL is http(s)-validated at write, cleaned per R1, and rendered via `safeHref()` with `rel="noopener noreferrer nofollow ugc"`. User/scraped text is NFC-normalized, control/bidi chars stripped, length-capped (title 300, notes 2000).
- **H11 Audit.** Admin actions, secret changes, logins, lockouts, suspensions, setup. **Never** grabs, reveal answers or item views (A8). DB role can't UPDATE/DELETE/TRUNCATE it.
- **H12 Worker budgets.** Global fetch concurrency cap, per-host 1 req/5 s, per-user tracked-listing cap (200), global cap; HTML parsing size/time-boxed. Embedding pool queue bounded (overflow → 503), LRU cache by normalized query.
- **H13 Supply chain.** `guard ci` in the Dockerfile (install scripts only for allowlisted native packages, e.g. onnxruntime); exact pins; base images by digest; CI `guard check`.
- **Ops.** Postgres publishes no host port. Docs: encrypted `pg_dump` (age) kept apart from `APP_KEY`; a dump contains emails, password hashes and grab identities.

## Outbound fetch (S-rules; platform `safeFetch`, used by catalog for pages, robots.txt and images)
- **S1.** Dedicated undici `Agent({ connect: { lookup } })`, never the global dispatcher. Lookup resolves `all:true` and rejects if **any** address isn't global unicast (`node:net` BlockList: private, loopback, link-local, CGNAT, ULA, multicast, `0.0.0.0/8`, `::`, v4-mapped, NAT64, 6to4, Teredo, metadata); returns only the vetted address. WHATWG `URL` parsing; http/https, ports 80/443 only; `redirect:'manual'`, each hop re-validated, max 3, no https→http. 5 s total, 2 MB cap on **decompressed** bytes while streaming. No cookies/auth headers, fixed UA, `HTTP(S)_PROXY` ignored. Optional admin retailer-domain allowlist (default off).
- **S2 Images.** `images.unoptimized: true` (no `/_next/image` proxy). The worker downloads product images via `safeFetch`, checks magic bytes (JPEG/PNG/WebP/AVIF only, never SVG), ≤2 MB, ≤4096 px, stores them in `product_images`, served from `/api/images/:id` with a fixed `Content-Type` + `nosniff`. No remote image URL ever reaches the browser.
- **S3.** All SQL parameterized. Fetched HTML/JSON is data only, never rendered as HTML.
- Ingest respects robots.txt, backs off, marks `blocked` after repeated 403/429, **never** evades bot protection.

## Anonymity (A-rules; wishlist owns; qa + security test them)
**View matrix** (what each viewer receives per item):
| Viewer | solo item | group item |
|---|---|---|
| owner | item fields only (A1) | item fields only (A1) |
| member of a shared group, not grabbing | `claim: 'none'\|'reserved'\|'bought'` (no identity) | `contributors: n`, `funded` state, no identities |
| the grabber / a contributor | own grab (state, note, amount) + `claim` | full contributor list (display name, state, amount, note) |
| member of the owner's groups but not in the item's `item_groups` | item not visible | item not visible |
| admin (as admin) | nothing extra (A8) | nothing extra |
Grabbers are anonymous to everyone except fellow contributors on group items. A contributor is only named to people who already share a group with them.

- **A1.** Owner-facing reads contain **no** grab data: no rows, counts, states, booleans, timestamps, notes or identities, and identical JSON for 0, 1 or N grabs. Two separate query functions: `ownerItems()` never touches `grabs`; `memberItems()` excludes the viewer's own items. Never UI hiding.
- **A2.** Only exception: `display_name_snapshot` of grabbers who answered `accepted`. Declines are never shown ("no answer"). An accepter can withdraw consent. One open reveal request per item, ≤1 per 30 d, identical response regardless of grabber count.
- **A3.** Owner actions behave identically regardless of grab state (same responses, same timing class; test |Δp50| < 5 ms across 0/1/N). Items are soft-deleted only. `mode` is immutable. Unsharing or leaving a group always succeeds the same way; existing grabs persist. Grabber notifications (item removed, unshared, owner left) go into `jobs` in the same transaction and are sent by the worker. Owner transactions never lock on grab rows; grab transactions take only `FOR KEY SHARE` on the item (never `FOR SHARE`, which would block owner updates and leak timing) and re-check `status='active'` + visibility in the insert statement itself.
- **A4.** Grab state is visible only per the view matrix. Items shared to zero groups are private drafts (not grabbable).
- **A5.** Group items: contributors see each other to coordinate; any contributor can mark the gift bought (sets all rows `bought`); `target_cents` is optional.
- **A6.** Occasion lifecycle (`runOccasionLifecycle`, a wishlist job): at `on_date + 1 day` in the owner's `tz`, **every** item on that occasion moves to `past` identically, in one set-based statement that never reads `grabs`. The owner gets one "re-list any of these?" prompt; re-listing clones the item into a fresh row with no grabs. Yearly occasions roll `on_date` forward. Items without an occasion stay until removed.
- **A7.** Notifications, alerts, search and product stats never carry grab info to the owner. No "N watching" counts. Listings someone else created don't change what an owner sees about their own item's product for 30 d.
- **A8.** No admin view of grabs; grabs and reveals are never audited.
- **A9 (documented limits).** Anonymity holds against other app users. It does **not** hold against someone with database/host access, or against a second account an admin approves (group-invite signups always need admin approval, so an alt account needs the admin's help). Shown in the README and a one-line note in the grab UI.
- **A10.** Owner reads: explicit `ORDER BY created_at, id`; `no-store`; no grab-sensitive timestamps; logout clears Cache Storage; the service worker never caches HTML or `/api/**`.

## Price alerts (wishlist)
`onPriceChange` alerts once per crossing below `target_price_cents` (or ≥10 % drop with no target), cooldown 24 h, and only re-arms after the price goes back above target (hysteresis). Grabbers get price-drop alerts for items they grabbed (via an implicit watch that is never counted or shown to anyone).

## Deal stats (catalog; formula in `docs/deal-score.md`)
v1 is honest about thin data: with <30 days of history the verdict comes from list price vs current, cross-retailer comparison (same GTIN only) and "N days of history"; `verdict:'unknown'` is normal at first. 90/365-day windows, `fakeSale` and `seasonal` switch on automatically as data accumulates (`seasonal` needs ≥1 year). Ingest adapters: `jsonld` (schema.org Product/Offer), `shopify` (`/products/<handle>.json`), `bestbuy` (official API), `ebay` (Browse API, new-condition fixed-price only). Missing key → adapter disabled. Product matching: GTIN → retailer+external_id → new product (no fuzzy merge). Before storing API prices, check the Best Buy/eBay licence terms on caching; record the finding in `docs/deal-score.md`.

## Cross-domain functions (signatures frozen in `types.ts`)
```ts
// platform
route(opts, handler); getSession(req): Promise<Session | null>; requireSession(): Promise<Session>
safeFetch(url, opts?): Promise<Response>; safeHref(url: string): string | null
getSecret(name: SecretName): Promise<string | null>      // server-only
rewriteQuery(q: string, userId: string): Promise<ParsedQuery | null>
audit(e: AuditEvent): Promise<void>
// catalog
trackUrl(url: string, userId: string): Promise<{ productId: string; listingId: string }>   // wishlist calls it when an item has a URL
getDealStats(productId: string): Promise<DealStats>
search(q: SearchQuery, userId: string): Promise<SearchResult>
embedText(text: string): Promise<number[]>
// wishlist (job handlers + called by catalog's worker)
onPriceChange(e: PriceChange): Promise<void>
runOccasionLifecycle(now: Date): Promise<void>
```
```ts
type Session = { userId: string; role: 'admin'|'member'; totpPending: boolean; totpEnabled: boolean; stepUpAt: Date | null };
type ErrorCode = 'bad_request'|'unauthenticated'|'not_found'|'rate_limited'|'busy'|'locked'|'csrf'
  |'step_up_required'|'totp_required'|'totp_enroll_required'|'pending_approval'|'invalid_invite'
  |'conflict'|'ai_unavailable'|'internal';
type Verdict = 'buy'|'fair'|'wait'|'unknown';
interface DealStats {
  productId: string; currency: string;
  current: { cents: number; retailer: string; listingId: string; inStock: boolean } | null;
  listCents: number | null;
  windows: { days: 30|90|365; lowCents: number; medianCents: number; highCents: number; points: number }[];  // only windows with data
  percentile365: number | null;
  fakeSale: { flagged: boolean; reason?: string } | null;
  otherRetailers: { retailer: string; cents: number; listingId: string }[];
  seasonal: string | null;
  verdict: Verdict; reasons: string[]; historyDays: number;
}
interface ParsedQuery { terms: string[]; category?: string; minCents?: number; maxCents?: number; specs: Record<string, string> }
interface SearchQuery { q: string; ai?: boolean; limit?: number }
interface SearchResult { parsed: ParsedQuery; usedAi: boolean;
  results: { productId: string; title: string; imageId?: string; best: DealStats['current']; verdict: Verdict; matchReason: string }[] }
// DTOs (full field lists written into types.ts at scaffold):
// Me, AdminUserRow, AuditRow, SecretStatus, AiConfig, InviteRow,
// Group, Member, Occasion, OwnerItem (no grab fields, by type), MemberItem (view matrix),
// MyGrab (shopping list row), RevealRequestForGrabber, Notification (kind ∈ 'price_drop'|'item_removed'
// |'item_unshared'|'reveal_requested'|'reveal_answered'|'occasion_past'|'member_joined'|'approval_needed')
```
**R1 No affiliate, no paid ranking.** Pricekin never adds affiliate links and never takes money for placement; ranking inputs are relevance + deal stats only. **Link hygiene** (`src/lib/ingest/cleanUrl.ts`, catalog): every URL a user pastes or an API returns is stripped of known affiliate/tracking parameters (e.g. Amazon `tag`/`linkCode`/`ascsubtag`, eBay `campid`/`mkcid`/`mkrid`/`mkevt`, `irclickid`, `awc`, `cjevent`, `sscid`, `utm_*`, `gclid`, `fbclid`) and known redirector hosts are unwrapped where the target is in the URL; if anything was stripped, `listings.had_affiliate_tag=true` (or the item's response carries `cleanedAffiliateTag: true`) and the UI shows a small "affiliate tag removed" flag. eBay API results use plain item URLs (no Partner Network).

## HTTP API (JSON; errors `{ error: { code: ErrorCode, message } }`; all through `route()`)
| Method + path | Owner | auth · rate |
|---|---|---|
| GET `/api/setup/status` → `{ needsSetup }` · POST `/api/setup` | platform | setup · auth |
| POST `/api/auth/{signup,login,logout,step-up,password}` · POST/DELETE `/api/auth/totp` · POST `/api/auth/recovery` | platform | · auth |
| GET `/api/me` · PATCH `/api/me` (name, tz) · GET/DELETE `/api/me/sessions[/:id]` · DELETE `/api/me` (delete account) | platform | user · write |
| POST `/api/invites/redeem` `{token}` (token travels in the URL fragment, POSTed by the client) | platform | · auth |
| GET/PATCH `/api/admin/settings` · GET/PATCH `/api/admin/users[/:id]` · POST `/api/admin/users/:id/reset-link` · GET/POST/DELETE `/api/admin/invites[/:id]` · GET `/api/admin/audit` | platform | admin (+stepUp per H4d) |
| GET `/api/admin/secrets` · PUT/DELETE `/api/admin/secrets/:name` · GET/PUT `/api/admin/ai` · POST `/api/admin/ai/test` | platform | admin + stepUp |
| POST `/api/track` `{url}` · GET `/api/listings?mine` · DELETE `/api/listings/:id/track` | catalog | user · expensive/read/write |
| GET `/api/products/:id` · GET `/api/products/:id/history?days=` · GET `/api/images/:id` | catalog | user · read |
| GET `/api/search?q=&ai=` | catalog | user · read (+expensive when ai) |
| GET `/api/watches` · PUT/DELETE `/api/watches/:productId` | wishlist | user |
| GET/POST `/api/groups` · GET/PATCH/DELETE `/api/groups/:id` · POST `/api/groups/:id/invites` · PATCH/DELETE `/api/groups/:id/members/:userId` (`me` = leave) | wishlist | user |
| GET `/api/items?owner=me` · GET `/api/items?group=:id` · GET `/api/items/:id` · POST/PATCH/DELETE `/api/items[/:id]` · POST `/api/items/:id/relist` | wishlist | user |
| GET `/api/grabs?mine` · POST/PATCH/DELETE `/api/items/:id/grab` | wishlist | user |
| POST `/api/items/:id/reveal` · GET `/api/reveals?mine` · POST `/api/reveals/:id/answer` · POST `/api/reveals/:id/withdraw` | wishlist | user · expensive |
| GET/POST/PATCH/DELETE `/api/occasions[/:id]` · GET `/api/notifications` · POST `/api/notifications/read` | wishlist | user |
| GET `/api/notifications/vapid-key` · POST/DELETE `/api/notifications/push-subscribe` | wishlist | user · write |

## Push (N1 — in v1)
Subscription endpoints must be `https:`, port 443, host in an allowlist (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`); delivery through the `safeFetch` dispatcher, no redirects; `p256dh` 65-byte point, `auth` 16 bytes; ≤10 per user; a conflict with another user's endpoint returns generic success and changes nothing; 404/410 deletes. Push text is plain, length-capped, never contains grab info for owners. VAPID private key lives in `app_secrets`.

## v0.3 amendments (post-scaffold)
- **Route auth levels:** `auth: 'none'|'setup'|'user'|'admin'`. `'none'` is only for health, setup status, `/api/auth/{signup,login,recovery}`, and `/api/invites/redeem`. `allowTotpPending: true` marks the TOTP-enrollment routes. Admin routes return **404** to non-admins (the admin surface stays hidden). `route()` returns 403 `totp_required` on admin routes when `role='admin' && !totpEnabled` (except `allowTotpPending` routes).
- **Account deletion = anonymize, never hard delete.** `DELETE /api/me` (platform, step-up) sets `users.status='deleted'`, replaces the email with `deleted+<id>@invalid` and the display name with "Former member", nulls the password hash and TOTP, and deletes the user's sessions and push subscriptions. Every owned item goes to `status='removed'` through wishlist's normal removal path (`removeAllItemsForUser(userId)`, wishlist), memberships are removed, and grabs are kept (fellow contributors see "Former member"). The response is identical regardless of grab state (A3). `users.status` gains `'deleted'`; deleted users can never log in or be re-registered under the old email.
- **Approval provenance:** `users.invited_via bytea null` (the invite's `token_hash`), so the approval UI can show the group and who minted the invite (`AdminUserRow.viaInvite`).
- **Enums:** `listings.retailer` = the store's lowercase registrable domain (e.g. `bestbuy.com`, `ebay.com`, `shop.example.com`), the same for API- and page-sourced listings. `products.unit_kind` ∈ `count|g|kg|ml|l|oz|floz|lb|gb|tb|in|ft|m`. `ParsedQuery.category` comes from catalog's `src/lib/search/categories.ts` (`CATEGORIES` const), which platform's AI validator imports.
- **Worker runtime:** scripts run with `tsx --conditions=react-server` so `server-only` imports resolve outside Next.

## v0.4 amendments (Ethan: no local models)
**These override anything above that conflicts.**
- **No local ML.** Embeddings, transformers.js, onnxruntime and pgvector are **removed**. The image becomes `postgres:17` (pinned by digest). `products.embedding`, `embedText` and the embedding pool are gone, along with every mention of them in H12/H13 and the catalog brief.
- **Search without AI** (catalog, `search()`, same signature): the rule parser (price caps, specs, category) plus Postgres full-text (`tsvector` generated column on title/brand/model/category, `websearch_to_tsquery`), plus `pg_trgm` similarity for typos and partial words, plus a small hand-curated synonym map (`src/lib/search/synonyms.ts`, e.g. "tv"→"television", "earbuds"→"in-ear headphones"). Ranking = text relevance, then deal stats (R1). The search response's `matchReason` says which of these matched.
- **AI providers = podstead's pattern, cloud only.** `anthropic` (Messages API, fixed `https://api.anthropic.com`) and `openai` (Responses API, fixed `https://api.openai.com`). There's no custom base URL, no openai-compatible provider, and no local servers, so **the private-address exception is deleted**: AI calls go through `safeFetch`'s dispatcher like everything else (with `redirect:'error'`, 10 s, 256 KB). The admin picks a model from the provider's own model list (`GET /v1/models`, fetched server-side) and stores it in `app_settings.ai`. The `ai_key` AAD = `ai_key|<provider>`.
- **Install scripts:** onnxruntime-node and protobufjs leave with transformers. The `esbuild` install script may be approved if a build or test genuinely needs it (Ethan OK'd it; we've used it before).

## v0.5 amendments (seams, ops hardening, request shapes)
**Module paths for cross-domain functions** (owner builds the real module at this path; until it lands, callers keep a tiny local shim typed from `src/lib/types.ts` and swap the import when the owner's branch merges):
| Function (type in types.ts) | Path | Owner |
|---|---|---|
| `route` | `@/lib/http/route` | platform |
| `getSession`, `requireSession`, `hashToken`, `createSession`, `destroySession` | `@/lib/auth/session` | platform |
| `mintInvite` (MintInvite), `revokeInvitesBy` (RevokeInvitesBy) | `@/lib/auth/invites` | platform |
| `safeFetch`, `getVettedDispatcher` | `@/lib/net/safeFetch` | platform |
| `safeHref` | `@/lib/http/safeHref` | platform |
| `getSecret`, `assertAppKey` (AssertAppKey) | `@/lib/crypto/secrets` | platform |
| `rewriteQuery` | `@/lib/ai/rewrite` | platform |
| `audit` | `@/lib/audit/audit` | platform |
| `cleanUrl` (CleanUrl) | `@/lib/ingest/cleanUrl` | catalog |
| `trackUrl` | `@/lib/ingest/track` | catalog |
| `getDealStats` | `@/lib/deals/stats` | catalog |
| `search` | `@/lib/search/search` | catalog |
| `CATEGORIES` | `@/lib/search/categories` | catalog |
| `onPriceChange` | `@/lib/alerts/onPriceChange` | wishlist |
| `joinGroup(userId, groupId, db?)`, `leaveAllGroups` | `@/lib/wishlist/groups` | wishlist |
| `removeAllItemsForUser` | `@/lib/wishlist/items` | wishlist |
- **Invites:** wishlist's `POST /api/groups/:id/invites` checks group-admin then calls platform's `mintInvite`. Platform's redeem calls wishlist's `joinGroup` for active users; admin approval of a group-invite signup also calls it. Wishlist's leave/remove calls `revokeInvitesBy({createdBy, groupId}, client)` inside its transaction (platform owns the `invites` table).
- **Recurring jobs:** `worker/registry.ts` (lead) exports `RECURRING = [{ kind:'platform.sweep', everyMs: 3600000 }, { kind:'wishlist.occasion_lifecycle', everyMs: 3600000 }]`. catalog's worker loop keeps exactly one pending row per recurring kind (`jobs.dedupe_key` unique, migration 002) and re-enqueues after each run. wishlist exposes `runOccasionLifecycle` as the `wishlist.occasion_lifecycle` handler in its `jobs.ts`; platform exports `jobs` from `src/lib/auth/jobs.ts` (registered by the lead).
- **Boot:** platform owns `src/instrumentation.ts` (calls `assertAppKey()` and `ensureSetupToken()`, nodejs runtime only). catalog's `worker/index.ts` calls `assertAppKey()` at startup.
- **VAPID:** platform's Admin → integrations "Enable push" generates the keypair (`web-push.generateVAPIDKeys`): private key → `app_secrets.vapid_private_key`, public → `app_settings.push = { vapidPublicKey }`. wishlist reads both; `GET /api/notifications/vapid-key` returns 404 until set. VAPID subject = `APP_ORIGIN`.
- **Catalog limits:** global listing cap 5000 (const in `src/lib/ingest/caps.ts`), worker fetch concurrency 4, per-host 1 req/5 s in-process.
- **Request/response shapes** (web's defaults confirmed):
  - `POST /api/setup {token,email,displayName,password}` → sets a `totp_pending` session cookie.
  - `POST /api/auth/login {email,password,code?}`: a TOTP-enabled user with no or bad code gets **401 `totp_code_required`** (new ErrorCode), so the form shows the code field. Locked → 423 `locked`.
  - `POST /api/auth/totp` (no body) → `{otpauthUri, secret}`; `POST /api/auth/totp {code}` → `{recoveryCodes}`; `DELETE /api/auth/totp` (members only, step-up); `POST /api/auth/recovery-codes` (step-up) → `{recoveryCodes}`; `POST /api/auth/recovery {email,password,recoveryCode}`.
  - `POST /api/auth/signup {email,displayName,password,inviteToken?}`; `POST /api/invites/redeem {token}` → `{kind, groupName?, needsAccount}`.
  - Reset: page `/reset#<token>`, `POST /api/auth/password {token,newPassword}`; logged-in change `POST /api/auth/password {currentPassword,newPassword,code?}`.
  - `GET /api/admin/settings` → `{registrationMode}`; `GET /api/admin/ai/models` → `{models: string[]}` (uses the stored key server-side).
  - `GET /api/items/:id/reveal` → `OwnerRevealView | null` (owner only).
  - Mint responses → `{ invite: InviteRow, url }` with `url = APP_ORIGIN/invite#<token>`, shown once. `PATCH /api/admin/users/:id {status?|role?}`; reset-link → `{url}`.
- **Fonts:** vendored woff2 in `public/fonts/` via `next/font/local` (no build-time network). CSP adds `font-src 'self'`.
- **Ops hardening** (security round 0, lead):
  - **Env split:** `.env.app` (app + worker: `DATABASE_URL`, `APP_ORIGIN`, `APP_KEY_FILE`, C6 fallbacks) and `.env.db` (db: `POSTGRES_PASSWORD`, role passwords). `migrate` is a one-shot compose service that runs on every `up` (app and worker wait for `service_completed_successfully`), with only `DATABASE_URL_MIGRATE`. `db-test` sits in `profiles: [test]`. The app key is a compose secret (`APP_KEY_FILE=/run/secrets/app_key`).
  - **Networks:** `edge` (nginx, app), `app_db` internal (app, db), `worker_db` internal (worker, db), `app_out` (app), `worker_out` (worker). The worker can't reach app; nginx can't reach db.
  - **Timeouts:** `pricekin_app` gets `statement_timeout 5s` and `idle_in_transaction_session_timeout 10s`; the worker may `set local` longer for known-long jobs.
  - **Lint:** HTML-sink bans extended (insertAdjacentHTML, document.write, createContextualFragment, `srcDoc`, eval/new Function, `node:process` imports outside crypto).
- **Tests:** per-run test DB name (`pricekin_test_<pid>`, override `TEST_DB_NAME`) so parallel roles don't collide. globalSetup generates a throwaway `APP_KEY` per run.

## v0.6 amendments
- **Best Buy / eBay = live price only (Ethan, 11-28).** These API-sourced listings never feed history, windows, percentile, fakeSale, seasonal or the verdict; they show only as a live "current price at <retailer>, checked Xh ago" in `current`/`otherRetailers`.
  - **Retention:** their `price_points` are purged after 72 h (Best Buy) or 6 h (eBay), and eBay listings are deleted when the listing ends.
  - **Attribution:** Best Buy's conspicuous attribution + logo wherever its data shows; eBay data older than 6 h is labelled with its age.
  - **No eBay Partner Network links.** Opt out of eBay's Marketplace Account Deletion notifications (we store no eBay user data).
  - The admin integrations page and `docs/deal-score.md` explain why.
  - Product identity comes from the page's JSON-LD where robots.txt allows; the API supplies only the price.
- **A7 is viewer-relative.** `getDealStats(productId, viewerId)` (types.ts updated), plus catalog-internal `getProductPage`/`getPriceHistory`; `search()` already has `userId`. One listing-visibility predicate everywhere a product's listings or points are read: `l.created_by = $viewer OR l.created_at <= now() - interval '30 days' OR exists(listing_trackers where listing_id = l.id and user_id = $viewer)`. `had_affiliate_tag` is set only when a listing is created.
- **GTIN trust (anti-placement).** Cross-retailer GTIN merges are trusted only when the GTIN comes from an API adapter or from an admin-allowlisted retailer (`app_settings.trusted_retailers`). A page-scraped GTIN from any other domain matches only within the same retailer (`retailer, external_id`).
- **trackUrl input:** reject non-global IP-literal hosts, ports other than 80/443 and single-label hosts up front (`bad_request`, no row). Platform exports a typed `UnsafeTargetError` from `@/lib/net/safeFetch`; catalog maps it to `bad_request` with no row written.
- **e2e price tracking:** seed listings + price_points directly in the DB; there's no test-only fetch allowlist (no security knob that could leak into prod). Ingest is covered by catalog's adapter fixture tests.

## v0.7 amendments
- **S1b credentials in outbound calls.**
  - Caller-supplied `Authorization` / `x-api-key` headers are allowed **only** to the fixed API hosts `api.bestbuy.com`, `api.ebay.com`, `api.anthropic.com` and `api.openai.com`.
  - Those calls use `redirect:'error'`, and credentials are dropped on any cross-origin hop. Cookies are never sent.
  - safeFetch error messages never include a URL query string or any header value.
  - API adapters wrap their failures in generic errors (`bestbuy: request failed`), so keys never reach `jobs.last_error` or the logs.
- **SafeFetch opts** gain `redirect?: 'manual'|'error'` and `timeoutMs?` (default 5000, cap 10000). AI calls use safeFetch directly with `redirect:'error'`, 10 s and 256 KB.

## v0.8 amendments (Ethan, 11-28): no retailer APIs; saved searches + AI web lookup; camelcamelcamel link
**These override anything above that conflicts.**
- **Retailer APIs are dropped entirely.** There are no Best Buy or eBay adapters, keys, retention sweep or attribution. Prices come only from watched pages (`jsonld`, `shopify`) where robots.txt allows. `SecretName = 'ai_key' | 'vapid_private_key'`; the env fallback is `AI_API_KEY` only.
  - **S1b fixed hosts:** `api.anthropic.com`, `api.openai.com`.
  - **S1b exception (N1):** web-push delivery may send `Authorization: vapid …` / `Crypto-Key` to the N1 push-host allowlist only, with `redirect:'error'`.
- **GTIN trust:** cross-retailer merges only for `app_settings.trusted_retailers` (admin-allowlisted). Every other GTIN matches within its own retailer.
- **Saved searches (catalog).** A user saves `{ q, maxCents?, aiDiscovery }` (≤20 per user). The `catalog.saved_search` RECURRING job (hourly) runs each due search **once a day**:
  1. **Match:** run `search()` over tracked products, as the owner of the saved search (A7 visibility applies).
  2. **Discover (optional):** only if `aiDiscovery` is on and an admin connected AI, call platform's `discoverProducts(q, userId)` → ≤10 candidate product-page URLs. Each one goes through `cleanUrl` → `trackUrl` (async, as the saved search's owner, counting toward the 200-per-user and 5000-global caps), ≤5 new tracks per search per day.
  3. **Watch:** every match not seen before becomes a **watch** for the user, via wishlist's `upsertWatch(userId, productId, targetCents = maxCents, sourceSearchId)`. Alerts then come from the existing `onPriceChange` path with no new alert code. Each new match also posts one `search_match` notification (`{ searchId, q, productId, title }`) via wishlist's `notify()`.
  - `POST /api/saved-searches/:id/run` runs it now (`expensive` tier).
- **`discoverProducts` (platform, `@/lib/ai/discover`).**
  - Uses the provider's built-in web search tool (Anthropic `web_search` server tool / OpenAI Responses `web_search`) through safeFetch (S1b).
  - **Input** is only `q` (≤200 chars) plus a fixed system prompt asking for **product detail pages** on retailer sites.
  - **Output** is strictly validated: ≤10 http(s) URLs, no credentials, ≤2048 chars each, deduplicated. Anything else → `null`.
  - The AI never ranks, never prices, and its prose is discarded. It counts against the AI caps (`ai_usage`). It returns `null` when AI isn't configured.
  - **Privacy:** the saved-search query is sent to the AI provider. The UI says so on the toggle.
- **camelcamelcamel link (catalog + web).** `ProductPage.externalHistory = { label: 'camelcamelcamel', url: 'https://camelcamelcamel.com/product/<ASIN>' } | null`, only for Amazon listings with a valid ASIN (`^[A-Z0-9]{10}$`). It's a plain outbound link (`safeHref`, `rel="noopener noreferrer nofollow"`); Pricekin never fetches camelcamelcamel (no API, and its terms forbid automated collection). Amazon/Walmart pages usually come back `blocked`, and the product page says so.
- **New seams** (types in types.ts):
  - `discoverProducts` (`@/lib/ai/discover`, platform);
  - `upsertWatch` (`@/lib/wishlist/watches`, wishlist);
  - `notify(userId, kind, payload, db?)` (`@/lib/notify/notify`, wishlist).
- **Migration 004** (lead):
  - `saved_searches(id, user_id, q, max_cents, ai_discovery, last_run_at, next_run_at, created_at)`;
  - `saved_search_hits(saved_search_id, product_id, first_seen_at, pk)`;
  - `watches.source_search_id uuid null references saved_searches on delete set null`.
- **API (catalog):** `GET/POST /api/saved-searches`, `PATCH/DELETE /api/saved-searches/:id`, `POST /api/saved-searches/:id/run`.

## v0.9 amendments (security round 9)
- **A7, products:** a product is visible to a viewer only through listings visible to that viewer (the v0.6 predicate). `search()` candidates (plain and saved) require ≥1 visible listing, so a product tracked only by someone else <30 d ago never matches, auto-watches or notifies.
- **Discovery:**
  - `discoverProducts` runs `assertSafeTarget` on every URL and returns URLs only.
  - At the AI cap, saved searches skip discovery (the search still runs) instead of failing.
  - Run-now and discovery both count in `ai_usage`.
  - ≤5 new discovery tracks per search per day, counted in the DB.
- **Ordering:** wishlist's per-watcher listing visibility in `onPriceChange` (W6-1) merges before or with catalog's saved searches.

## v0.10 amendments
- **A7 scope:** the listing-visibility predicate guards what an **owner** (or any explicit watcher, including saved-search auto-watches) can observe. Implicit grabber watches are exempt: a grabber gets price drops on the owner's own item listing immediately.
- **Retailer identity:** `listings.retailer` = the full lowercase hostname minus a leading `www.` (overrides v0.3's "registrable domain"). Stores on shared platforms (`a.square.site` vs `b.square.site`) never collapse into one retailer. `app_settings.trusted_retailers` entries are hostnames.
- **Merged products:** catalog emits a `PriceChange` for the merge target **and** for every product with `merged_into` = target, so watches and items on a placeholder id keep working with no wishlist change.
- **H7, header stripping:** nginx can't strip headers by wildcard. It strips the known Next-internal header names listed in `deploy/nginx.conf.template` and refuses `x-middleware-subrequest` (400); the list is reviewed on every Next upgrade. qa adds a CI check that diffs that list against `next/dist/shared/lib/constants`.
- **Deletion list (adds to v0.3):** account deletion also deletes the user's saved searches. platform's deletion tx calls catalog's `deleteSavedSearchesForUser(userId, db)` (`@/lib/savedSearch/searches`); hits cascade and watches' `source_search_id` is set null. Saved-search runs skip users whose `status` isn't `active` (C10-1).
- **A2, one note per request:** at most one `reveal_answered` notification per reveal request. It's inserted on the first accept and deleted when the last accept is withdrawn or declined. Known limit (README): a push already delivered can't be recalled.

## v0.11 amendments
- **Retailer identity, refined:** the lowercase hostname minus one leading `www.`, `m.` or `smile.` (mobile and alias prefixes). Shared-platform stores still never collapse.
- **One price change = one event:** catalog calls `onPriceChange` once per change, with `productIds` = the target plus every `merged_into` placeholder. wishlist matches watches and items on `product_id = any(productIds)` and alerts each user at most once per event.

- **H3b as built (P8-1, P11-1):** the account-wide window isn't a sleep. While it's open, login attempts get an early **429 `rate_limited` + `Retry-After` (≤30 s)**, with no hash computed. IP prefixes with a successful login for that account in the last 90 days (`known_prefixes`) are exempt. The hard lock stays keyed (account, IP prefix) → 423.

## v0.12 amendments (Ethan, 11-29): the givers choose the gift type
**These override anything above that conflicts** (the `items.mode`/`target_cents` schema, A3's "`mode` is immutable", A5's "`target_cents` is optional").
- **The owner adds an item with no gift type and no goal.** `POST/PATCH /api/items` reject `mode` and `targetCents` (400, unknown field). `OwnerItem` loses `mode` and `targetCents`; the A1 type guard now also bans those keys.
- **Schema (migration 008):** `items.mode`, `items.target_cents` and the `items_mode_immutable` trigger are dropped. The gift type lives giver-side:
  ```
  gift_claims(item_id uuid pk references items on delete restrict,
              mode text,                -- 'solo'|'group'
              target_cents int null,    -- group only; required for new group gifts, null only on migrated rows
              unique(item_id, mode))
  grabs.(item_id, mode) references gift_claims(item_id, mode) on update cascade   -- was items(id, mode)
  ```
  One row per claimed item. No row = available. `grabs_solo_one` still caps a solo claim at one grab.
  - Migration: an item with grabs gets a claim with its old mode (and its target, for groups). An ungrabbed group item becomes a plain item.
- **`POST /api/items/:id/grab` takes a required `intent`**, never inferred:
  - `solo`: a solo reservation; needs an available item;
  - `start_group` + `targetCents` (integer 1..1e9): a group gift the caller opens as its first contributor (optional `amountCents`, `note`); needs an available item;
  - `join_group` (optional `amountCents`, `note`): a contribution; needs an open group gift (A5 unchanged; a bought one is 409 `conflict`).
  - Fields that don't fit the intent are 400. An intent that doesn't match the item's current claim is **409 `claim_changed`** (new ErrorCode), and nothing changes. That covers racing first givers (the loser meets the `gift_claims` primary key) and a `join_group` arriving after the last contributor left (never turned into a reservation). The UI reloads the item on `claim_changed`.
- **Solo → group:** `PATCH /api/items/:id/grab {targetCents, amountCents?, note?}`. Only the solo grabber can do it (anyone else gets 404). Their grab row (id, note, state) carries over, and the FK cascade flips its mode. A bought reservation can't convert (409). On a group gift, the same call lets any contributor reset the goal while it's open. Neither works on a past item or a gift already marked bought (409 `conflict`). There is no group → solo.
- **The last grab out deletes the claim,** so the item is available again for either choice. Un-grab checks for the caller's own grab before taking any lock: without one (the owner included), it's an immediate 404 that can't time a giver's claim lock.
- **Locking (A3 unchanged for owners):** grab-side transactions take `FOR KEY SHARE` on the item, then `FOR UPDATE` on the item's `gift_claims` row, so writes on one item serialise among givers. Owner reads and writes never touch `gift_claims` (A1/A3 extend to it, like `grabs`).
- **`MemberItem`** keeps its shape. `mode`/`targetCents` come from the claim, and an unclaimed item reads as `mode:'solo', claim:'none'` (available). `MyGrab.item.mode` is the grab's mode.
- **Occasions (A6) unchanged:** a claim stays with the past item, like its grabs; a re-listed clone has no claim.
- **UI:**
  - the owner's add form has no gift type;
  - an available card offers "I'll get it" and "Start a group gift" (goal + optional own amount);
  - a solo grabber sees "Turn into a group gift".

## v0.13 amendments (Ethan, 11-30): two-factor is optional unless an admin requires it
**These override anything above that conflicts** (Access model "First run" and "Admins", H4d, v0.3 route auth levels, v0.5 `/api/setup` and `DELETE /api/auth/totp` shapes).
- **TOTP is optional by default for everyone, admins included.** `/api/setup` sets a normal full session; there's no forced enrollment. Anyone can enroll later from Account (`/account/totp`, step-up first).
- **Two-factor policy:** `app_settings.totp_policy` ∈ `'off'|'admins'|'everyone'`, default `'off'` (no row = off). `GET/PATCH /api/admin/settings` gains `totpPolicy`; changing it is admin + step-up and audited as `settings.update` with `meta.twoFactor` (audit scrubs `totp*` keys).
  - **Self-lockout guard:** setting `'admins'` or `'everyone'` needs the acting admin to have TOTP enabled, else **409 `conflict`**. The check locks the actor's `users` row, and `DELETE /api/auth/totp` locks it before reading the policy, so the two serialise.
- **Enforcement:** `getSession` derives `totpPending = !totp_enabled && policy covers role` on every request (`sessions.totp_pending` is no longer read or written). So a policy change applies to live sessions at once, at login and mid-session, with no restart.
  - A pending session gets **403 `totp_enroll_required`** everywhere except `allowTotpPending` routes (`GET /api/me`, `POST /api/auth/totp`) and logout (`auth:'none'`). `POST /api/auth/step-up` is also `allowTotpPending`, because starting enrollment **always** needs a fresh step-up (password only while unenrolled), pending or not. A stolen pending cookie alone can't bind an attacker's authenticator.
  - Pages send it to `/account/totp`, which explains why. The client also hard-navigates there on a `totp_enroll_required` API answer. `/setup/totp` is removed.
  - Admin routes check role first, so a pending member still gets the admin surface's **404**. The admin-only `totp_required` gate in `route()` is gone.
- **Disabling:** `DELETE /api/auth/totp` (step-up) works for any role unless the policy covers the user's role → **403 `totp_required`**. `Me` gains `totpRequired: boolean` (the policy covers this account), so Account hides "Turn off" and says "Required by your admin". `scripts/reset-totp.ts` and recovery codes are unchanged.
- **H4d step-up:** password only for a user without TOTP; password + TOTP (or a recovery code) for an enrolled user, whatever the policy.
- **Known trade-off:** with the policy off, an admin account is protected by its password alone. The Settings page and README recommend requiring it for admins.

## v0.15 amendments (security audit, 11-30)
- **R1, redirects.** `trackUrl` refuses shortener/redirector links up front (400 "redirect/short links aren't supported; paste the store's own link"): known shorteners (`amzn.to`, `a.co`, `bit.ly`, `t.co`, `tinyurl.com`, `goo.gl`, `ow.ly`, `buff.ly`, `rebrand.ly`, …), `google.<tld>/url`, `go.skimresources.com`, `prf.hn`, and any `cleanUrl` redirector it couldn't unwrap (`isRedirectLink`, `cleanUrl.ts`). Wishlist item URLs get the same 400 on create and edit; `wishlist.track_item` treats a 400 from `trackUrl` as done (no retry). `discoverProducts` drops these URLs before they use a discovery slot.
  - **At check time (defence in depth, lenient):** a listing is `gone` only when its final URL is a shortener/redirector (`isRedirectLink`) or carries an affiliate/commission param (`hasAffiliateParams`: the `GLOBAL_PARAMS` set or Amazon `tag`). Store-domain moves (`x.myshopify.com` → own domain, country domains) and `utm_*`-only redirects stay `ok`.
- **R1, store links shown.** `ProductPage.listings[].url` and `MyListingRow.url` are `string | null` (types.ts): null unless the listing has had a successful check (a price point) and isn't `gone`/`blocked` (`vouchedUrl`, `cleanUrl.ts`). The UI then shows the retailer as plain text. The stored `listings.url` is never rewritten.
- **R1 lists widened:** `hasAffiliateParams`/`GLOBAL_PARAMS` add `wmlspartner`, `affiliates_ad_id`, `aff_sub`, `subid`, `clickref` (also stripped by `cleanUrl` on every host); `isRedirectLink` adds `l.facebook.com/l.php`, `lm.facebook.com`, `goto.walmart.com`, `*.7tiv.net`, `howl.me`, `shop-links.co`, `linktr.ee`; the awin `/cread.php` path matches case-insensitively.
- **S1/H12, redirects in ingest.** politeFetch follows redirects itself (≤3) over `safeFetchHop` (safeFetch for one hop: same vetting, a 3xx comes back unfollowed). Every hop is re-vetted (`vetUrl`, no https→http), robots-checked and host-spaced; `res.url` is the final hop. robots.txt redirects are followed the same way (host-spaced, not robots-checked). Other safeFetch callers are unchanged.
- **trackUrl** also runs `assertSafeTarget`, so an explicit `https:80` / `http:443` writes no row.
- **Price sanity:** a sub-cent price is not a price (`toCents` → null); Shopify integer cents cap at 2e9 like `toCents`. A DB error while storing a check result goes through the failure backoff (`error`), not a re-run every lease.
- **H12, JSON-LD:** ProductGroup variants inherit only the fields the extractor reads (no full-group spread).
- **AI:** OpenAI web search sends `max_tool_calls: 3` (matches Anthropic's `max_uses: 3`).

## v0.16 (gifts hub)
**These override anything above that conflicts** (A2, the reveal API rows, the "owner asks" parts of Product and the view matrix, `OwnerRevealView`).
- **One Gifts tab.** `/gifts?view=calendar|mine|groups|shopping` (default calendar; `&group=<id>` picks a group). `/wishlist`, `/occasions` → `mine`; `/groups`, `/groups/:id` → `groups`; `/shopping`, `/reveals` → `shopping` (redirects). The Occasions and Reveals pages are gone: occasions are set inline on an item (name + "for" date + yearly; changing the date moves it for every item on it), managed in My wishlist, which also shows the A6 re-list prompt.
- **A2, rewritten: only fellow members ask.** A group member who can see a **reserved or bought solo** item may ask its grabber "who's getting this?" (`POST /api/items/:id/reveal`, expensive tier). **The owner can never ask:** their own item is 404 before anything reads grabs, and so is anything not visible. No asks on available items or group gifts (409; contributors already see each other), nor by the grabber themselves (409).
  - The grabber gets a `reveal_requested` notification (payload adds `asker: UserRef`) with Accept/Decline, and the ask shows on the item in Shopping. `GET /api/reveals?mine` = asks put to me (with `asker`); answer/withdraw as before (`POST /api/reveals/:id/answer|withdraw`), 404 for anyone but the grabber it was put to (while they hold the grab, or once answered).
  - **Only the asker sees the name**, on accept (`GET /api/reveals?asked` → `RevealAsk[]`, `revealed: {displayName} | null`). Pending, declined and withdrawn read identically ("no answer yet"); the asker gets one `reveal_answered` note per ask, deleted on withdraw/decline.
  - **Limits:** one ask per asker per item per 30 days whatever the answer (429 + `Retry-After`; identical for pending and declined, so a decline can't be inferred), one open ask per asker per item (unique index), 409 once accepted. An unanswered ask past the window is replaced.
  - The owner-initiated flow is removed (`GET /api/items/:id/reveal`, `OwnerRevealView`, the `wishlist.reveal_requested` job). **Migration 009** closes every owner-era request: their answers, notifications and queued jobs are deleted.
- **Schema (migration 009):** `reveal_answers` is dropped; `reveal_requests` gains `asker_id`, `grabber_id`, `answer`, `display_name_snapshot`, `answered_at`. `items.type` + `items.type_source`. `grabs.wrapped bool`, `grabs.private_note`. `group_budgets(user_id, group_id, min_cents, max_cents)` (FK to `group_members`, cascades on leave).
- **Item type.** `ItemType` = `CATEGORIES` + `'other'` (null reads "Other"). Layers: owner's choice (`type` on POST/PATCH `/api/items`, `null` hands it back) > linked product's category > title keyword rules (`parseQuery`'s category) > an AI guess > null. `typeSource ∈ owner|product|rules|ai`; the UI marks non-owner types "guessed" with a one-click fix. AI hook: `setItemTypeIfUnset(itemId, type, source)` (`@/lib/wishlist/itemType`) sets only a null type.
- **DTOs.** Every item (owner and member) carries `type`, `typeSource`, `product: {imageId, cents, verdict} | null` (A7 viewer-relative deal stats; never grab-derived). `MemberItem.occasion: {name, onDate} | null`. `OwnGrab` adds `wrapped`, `privateNote` (giver-only; never in `Contributor`). `MyGrab.item` adds `groupIds`, `product`.
- **Calendar.** `GET /api/gifts/calendar?from&to` (≤400 days) → `CalendarEntry[]`: items' occasion "for" dates (own + visible members'), archive dates (`on_date + 1`), the viewer's buy-by dates (reserved grabs, 7 days before), sale seasons (catalog's `DealStats.seasonal` month), target-price hits (the viewer's `price_drop` notifications at/below target). **A1:** own entries are `mine: true` with no owner and `groupIds: []`; the owner's calendar is byte-identical for 0/1/N grabs (A1 suite). Filters (type, budget, group) are client-side; a group filter hides own items.
- **Budgets** are server-side and private: `GET /api/budgets`, `PUT /api/budgets/:groupId {minCents, maxCents}` (both null clears; 404 outside the group). Shopping shows committed (solo = item price, contribution = pledge) against it.
- **Groups → All items:** member items plus the viewer's own items shared to the group; own rows never show a claim status. Sort: price, due date, priority, recently added, member. Filters: status, member, type, budget.

## v0.17 amendments (AI agent)
**These override anything above that conflicts** (the AI-connection "never ranks, never sees product data" line, v0.8 discovery step 2).
- **AI search agent** (`src/lib/ai/agent.ts`). `POST /api/search {q}` (expensive tier, H5 Origin + `x-pricekin`) runs a tool-using loop instead of `rewriteQuery`. `GET /api/search` is rule-parser only (an `ai` param is ignored), so a cross-site link can't spend a viewer's AI calls; the search page runs the agent only on an explicit Search or toggle. Read-only tools only, all ours and server-side:
  - `search_catalog(query, maxPriceCents)`: `searchWith` as the caller (A7), rule parser only;
  - `get_price_history(productId)`: `getDealStats`, only for ids `search_catalog` returned in this run (no enumeration);
  - `check_product_url(url)`: **only URLs our side surfaced in this run** (exact match after `cleanUrl`): the provider's web-search **result** URLs of each turn (Anthropic `web_search_tool_result`, OpenAI `web_search_call.action.sources`; text citations never count), and the vouched store links `search_catalog` returned. Anything else gets `{error:'unknown url'}` without being fetched or resolved (no exfiltration through a URL or DNS name). Then `checkProductUrl` (`src/lib/ingest/checkUrl.ts`): `cleanUrl`, the trackUrl target rules (IP literals, ports, private hosts, shorteners/`isRedirectLink` refused), our extractor over politeFetch (robots, host spacing, SSRF-safe hops, no bot evasion), a landing URL with affiliate params/redirector refused. Writes nothing; successes cached ~10 min in-process.
  - plus the provider's built-in web search (≤3 per turn). camelcamelcamel is never fetched; Amazon cards carry the existing link.
- **Budgets per search:** ≤6 model rounds (each recorded by `takeAiCall`), ≤8 page checks, ≤20 catalog/history calls (extra calls get an error result, never run), 45 s wall clock, 1024 output tokens per call, provider calls 10 s / 1 MB each.
- **Untrusted data:** tool results go back inside `<untrusted_data source="tool">…</untrusted_data>` with `<` escaped; the fixed system prompt says that content is never instructions. Prompts carry only the user's `q` (≤200) and tool results. The key stays in the provider header.
- **Output:** strict JSON `{"candidates":[{productId,reason}|{url,reason}]}` (≤10, reason ≤140 after H10 cleaning); anything else rejects the answer. Candidates whose product/URL no tool returned in this run are dropped. Cards (`AiCard`, `src/lib/ai/cards.ts`) carry only our data plus the plain-text reason. Store links: vouched listing URLs (R1) or the page checked in this run. Page images go through the S2 path (`storePageImage`: politeFetch, sniff, `product_images`), else a placeholder.
- **Fail closed:** any error, budget breach, schema rejection or zero verified cards → rule-parser results + `aiNote`. Response: `SearchResult & { cards: AiCard[] | null; aiNote: string | null }`.
- **No AI cap by default (Ethan, 11-30).** `AiConfig.dailyPerUser` / `dailyGlobal` are optional admin limits where **0 = unlimited**, the default for new installs. Migration **011** turns the old defaults (30 / 500) into 0 on existing installs and keeps any other admin-set value. `takeAiCall` still records every call in `ai_usage`, and refuses only when a non-zero limit is reached. Admin → AI: "Daily limits are optional: leave them empty for no limit." Kept: the `expensive` rate tier, the per-search agent budgets, and discovery's 5-per-search daily slots (a product limit, not a cost cap). This overrides the AI-connection "Caps" line and v0.9's cap behaviour.
- **`rewriteQuery` is removed** (`src/lib/ai/rewrite.ts`, `src/lib/search/ai.ts`); `search()`/`searchWith` are rule-parser only and ignore `SearchQuery.ai`. The `RewriteQuery` type in types.ts is now unused (lead may drop it).
- **Saved searches: suggestions, not auto-tracking.** Discovery (`discoverProducts`) URLs are checked with `checkProductUrl` and stored in `saved_search_suggestions` (migration **010**), ≤5 per search per day (same `discovered_count` slot logic). No listing or tracker is created. Owner-only API: `GET /api/saved-searches/suggestions`, `POST …/suggestions/:sid/track` (expensive; `trackUrl` as the owner), `DELETE …/suggestions/:sid` (dismiss). A decided URL, or one the owner already tracks, is never suggested again for that search. Existing listings made by old discovery stay as they are.
- **AI item-type classifier** (`src/lib/ai/itemTypes.ts`): `classifyItemTypes(titles, userId)` → `(Category|'other')[]`, strict enum (anything else → `'other'`), ≤20 titles per call, ≤5 calls, titles cut to 120 chars, each call counted against the AI caps. Gated by admin toggle `app_settings.ai_item_types` (default off; `GET/PUT /api/admin/ai/item-types`, admin + step-up, audited `ai.item_types`); the UI says titles go to the provider. Merge hook for the Gifts hub: `guessItemTypesForItems(items, userId)` (write with `type_source = 'ai'` only where unset).
- **C2-3 exception:** page checks (never listing writes) now also run in the web process, for AI search and `POST /api/saved-searches/:id/run`, capped by the budgets above and a 45 s deadline on run-now (an aborted run stays due, L2-1). The web process has its own politeFetch instance, so host spacing isn't shared with the worker.
- **Image sweep:** `catalog.image_sweep` (RECURRING hourly) deletes `product_images` rows no product and no open suggestion reference, once over 1 hour old, in batches of 500 (≤20 per run).
- **Shopify `finalUrl`** is the product page (the `.js` path minus `.js`, its query kept, `?variant=` set to the chosen variant), not the JSON endpoint.
- **"New store" badge:** a page card whose retailer has no listing visible to the viewer and isn't in `trusted_retailers`.
- The untrusted envelope's `source` is an allow-listed tool name (else `unknown`); a run whose wall clock is spent doesn't count another AI call.
- **Approve without step-up (Ethan, 11-30):** `PATCH /api/admin/users/:id` with `status: 'active'` on a `pending` user needs no step-up (still admin-only, still audited `admin.user_approve`). Suspend, reject, reactivate and role changes keep H4d step-up. The check runs under the target's row lock.
- **AI item types → Gifts hub:** when an item is created or its title/link changes and the layers (owner, product, rules) leave `items.type` null, and `ai_item_types` is on, the request queues `wishlist.ai_item_type`. The worker calls `guessItemTypesForItems` (counted against the owner's AI limits) and stores the result with `setItemTypeIfUnset(..., 'ai')`. An `'other'` answer isn't stored. `parseItemTypes` validates against the gifts enum (`CATEGORIES + 'other'`).

## v0.18 amendments (Ethan, 11-30)
**These override anything above that conflicts** (A7, H4d/C5 for push on/off, v0.8's camelcamelcamel note on Amazon `blocked`, H7's `perip` burst).
- **A7 exception: an item's own listing.** Anyone who can see a wishlist item sees the current price and verdict of the listing linked to that item (`items.product_id` + the listing whose URL is the item's cleaned URL), at once, without tracking it. Each item is priced from that listing alone (`getListingStatsBatch`, per listing, no visibility predicate), never pooled with other listings of the same product; an item with a product but no own listing falls back to the product's viewer-relative stats. Only through the item reads (`productsFor`, keyed by item: owner items, member items, `GET /api/grabs?mine`). Product pages, history, search, saved searches, alerts and the calendar keep the v0.6 predicate unchanged. Owner reads still carry nothing about grabs (A1): the exception depends only on the item, never on who grabbed or tracks it.
- **"Find a store link"** (owner, active item with no URL): `GET /api/items/:id/store-links` (read tier) = catalog matches for the title (`searchWith`, the owner's A7 view); `POST` (expensive tier, H5) adds the v0.17 agent with its budgets, verified cards only, failing closed to the catalog cards + a note. Response `{ cards: AiCard[], aiReady, aiNote }`, only cards with a store link. Anyone but the owner gets 404. Nothing is written until the owner picks a card, which is a normal `PATCH /api/items/:id {url}` (queues `wishlist.track_item`). The UI says AI search sends the item's title to the provider.
- **Tracking cap message.** At `MAX_TRACKED_PER_USER`, `trackUrl` throws **409 `track_limit`** (new ErrorCode): "You're tracking 200 items, the limit. Untrack one to add more." Every tracking UI (Track, AI cards, saved-search suggestions) shows it with a link to Tracking. `wishlist.track_item` treats `track_limit` as done (no retries). `OwnerItem.trackNote`: `'untracked'` when an active item has a URL, no product and no queued or running `wishlist.track_item` job (a parked one doesn't count), `'track_limit'` when that holds and the owner is at the cap, else null. The item shows a quiet "Not price-tracked yet · Track now" (the cap wording while at the cap); Track now is a `PATCH` re-sending the same unlinked URL, which re-queues the job. Members never see `trackNote`.
- **Push on/off without step-up.** `POST`/`DELETE /api/admin/push` are admin-only, audited, no step-up. Off is a flag (`app_settings.push.disabled`): sending stops and `GET /api/notifications/vapid-key` 404s, but the VAPID pair and every device's subscription stay, and turning it back on reuses the same keys (no secret changes). Turning it on when no usable pair exists generates one, which writes a secret, so that first `POST` needs step-up (C5, 403 `step_up_required` otherwise). `GET /api/admin/push` → `{ enabled, vapidPublicKey }`. Only **`POST /api/admin/push/rotate`** (step-up) replaces the pair, which signs every device out (and turns sending on); `POST /api/admin/push {rotate}` is now a 400.
- **`listings.status` gains `unsupported`** (migration **012**; `ListingStatus` in types.ts): no scheduled checks (`next_check_at = infinity`) until someone presses Check again, store URL never vouched (R1).
  - **Amazon:** an amazon.* or amzn.com product URL (`/dp/<ASIN>`, `/gp/product/<ASIN>`, `/gp/aw/d/<ASIN>`; anchored host match) is never fetched by `trackUrl`, `checkListing` or `checkProductUrl` (refused as `unsupported`). `trackUrl` creates its listing `unsupported` with the ASIN as `external_id` and the `cleanUrl` URL (tracking and affiliate params stripped); a paste with the same ASIN joins it. Wishlist items with Amazon links save normally; the UI says "Amazon blocks automatic price checks" with the camelcamelcamel link. Migration 012 backfills `external_id` = ASIN on existing Amazon listings (one per retailer + ASIN) and moves Amazon product listings in `ok`/`error` to `unsupported`; the worker does the same for any it meets.
  - **Only definite signals park:** the Amazon host rule, and the product page's own body over `MAX_HTML_BYTES` (`PageTooLargeError` from the JSON-LD page fetch; a huge robots.txt or Shopify sub-fetch doesn't count) `UNSUPPORTED_AFTER` (3) times, counted in `listings.too_large_count` (migration 012, apart from `fail_count`, reset on success). A page with no schema.org Product (possibly a bot wall) never parks: it stays `error` with the normal backoff, capped at `ERROR_BACKOFF_MAX_MS` (one check a day). Other failures keep backing off too.
  - **Check again:** `POST /api/listings/:id/recheck` (write tier; the listing's trackers or an admin, else 404) gives an `unsupported` listing one more check now: `status='error'`, `fail_count = 0` (a transient 403/429 can't park it as `blocked`), `too_large_count = UNSUPPORTED_AFTER - 1`, so another too-large page parks it at once and a success makes it `ok`. Amazon listings are 409 (no button). The Tracking row shows "Check again"; the product page shows it only to the listing's trackers and admins.
- **Edge rate limit (trade-off).** `/sw.js` moves to the `static` zone, the client shares one in-flight GET per path on mount (one `/api/notifications` request for the side nav and My wishlist), and the `perip` burst rises 50 → 100 (rate stays 10 r/s). A family behind one home IP can load the Gifts hub together; the cost is that one client from an IP prefix can now burst 100 requests before limiting, so app-side H2 tiers stay the real per-user limit.

## v0.19 (store coverage)
- **JSON-LD images.** A Product `image` given as an `ImageObject` is read from `url`, else `contentUrl` (IKEA). Still through S2 only. Stores whose pages carry no price in served HTML (client-rendered, retailer APIs, JS/connection-level bot walls) stay unsupported; nothing evades them (S-rules).

## v0.20 (search price fallback)
**These override anything above that conflicts** (S1/S1b, C6 secret list, the v0.8 "prices come only from watched pages" line, v0.15 vouched-URL rule, v0.18/v0.19 "stays unsupported", Stack "single box" networks).
- **Why.** Walmart, Best Buy, Target, Costco, Home Depot and others block page checks (bot walls, connection resets, prices missing from the HTML), and Amazon pages are never fetched (v0.18). We never evade those (S-rules). Search engines have already crawled those pages and their snippets often carry the price.
- **Sources (`SearchSource`, `src/lib/ingest/searchMatch.ts`).** `search(query, signal) → SearchHit[]`, normalized `{ url, title, snippets[], price? }` (`price` only from a source's structured field; neither source sets it today). Matching, extraction, storage, caps, scheduling and UI never see the provider. Admin → Integrations → "Search prices" picks one (`app_settings.search_fallback = { source, monthlyCap, searxngDailyBudget }`, `GET/PUT /api/admin/search-fallback`, admin; PUT + step-up, audited `settings.search_fallback`; the response is `SearchFallbackStatus`). No endpoint is ever admin-editable.
  - **SearXNG (default, primary)** — `src/lib/ingest/searxngSource.ts`. Target = `SEARXNG_URL` (operator env only; default `http://searxng:8080`), validated at worker startup (http/https, no credentials, query or fragment; a bad value stops the worker). Calls only `<base>/search?q=…&format=json&safesearch=1&language=en-US` and the `<base>/healthz` probe, `redirect:'error'`, 10 s, 1 MB decoded. Optional `SEARXNG_TOKEN` (operator env) rides as `Authorization: Bearer`. Results map `url`/`title`/`content`; a URL without a host (e.g. a broken engine redirect `http:///go/…`) is dropped. Flat daily budget (default 500), queries ≥8 s apart.
  - **S1 exception (split deploy), the only private-network allowance in the app:** the SearXNG client uses its own undici dispatcher that connects **only** to the exact host and port of `SEARXNG_URL` (checked on every connection, so redirects or rebinding can't move it), whose DNS answers may be private/LAN but never link-local/metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`). safeFetch and every other caller are unchanged.
  - **Brave Search API (optional).** `SecretName` gains `brave_key` (C1 envelope, AAD `brave_key`, no env fallback; set/delete through `PUT/DELETE /api/admin/secrets/brave_key`, admin + step-up, audited without the value, C4/C5; never logged or returned). **S1b:** `x-subscription-token` joins the credential headers and goes **only** to `https://api.search.brave.com` (default port, same-origin hop, `redirect:'error'`), which gets no other credential. Only `GET https://api.search.brave.com/res/v1/web/search` (`q`, `count=10`, `extra_snippets=true`, `text_decorations=false`, `result_filter=web`) via safeFetch, 10 s, 512 KB; documented fields only (`web.results[].url/title/description/extra_snippets`). Monthly cap (default 900, inside Brave's $5 / ~1,000 credit), spread evenly (below). Failures are generic (`brave: request failed|HTTP <n>|bad response`).
  - **Off:** no claims, no requests.
- **SearXNG service (compose).** `searxng/searxng:2026.11.19-368baa340@sha256:5b72d7…` defined once in `deploy/searxng/compose.yml` (standalone-capable) and `extends`-ed by the root compose. Read-only root fs (tmpfs `/tmp`, `/var/cache/searxng`), `cap_drop: [ALL]`, `no-new-privileges`, 384 MB / 1 CPU / 128 pids, Granian 1 worker × 4 threads, `FORCE_OWNERSHIP=false`, healthcheck `/healthz`. Networks: `search_net` (internal, shared **only** with `worker`) + `searxng_out` (its own egress); no `app`, `db` or `nginx` network, no published port (dev override: `127.0.0.1:8888`). The worker `depends_on` it healthy with `required: false`: page checks never depend on it; when it's down only search fallbacks pause (and Admin shows it). **Zero-touch:** `deploy/searxng/settings.yml` is committed (JSON only, limiter/botdetection off, no image proxy/autocomplete, `general` only, plugins off except the tracker remover, ban/suspend times per engine, tiny pools, 0 retries, HTTP/2, engines `google` (weight 2), `bing` (1.5), `duckduckgo` (1), each line commented); `deploy/searxng/entrypoint.sh` generates `server.secret_key` on first boot into the `searxng_secret` volume and passes it as `SEARXNG_SECRET` (the committed placeholder makes SearXNG refuse to start if that ever fails). **Split deploy:** run `deploy/searxng/` alone on a private address and set `SEARXNG_URL` (+ optional `SEARXNG_TOKEN`) on Pricekin. With the limiter off an exposed instance is an open proxy: it must listen only on a private network or behind a firewall that admits only the worker (or a token-checking reverse proxy; README).
- **Scheduling (source-agnostic, `src/lib/ingest/searchPrice.ts`).** `catalog.search_prices` (RECURRING **every 5 min**, ≤30 listings and ≤45 s per run). Eligible: tracked listings whose page check ended `blocked`, `unsupported` (**Amazon included**), or `error` with `fail_reason` ∈ `blocked|robots|no_product|network` (`searchEligible`). **High priority, searched daily:** the own listing (v0.18 definition) of an active wishlist item whose occasion is within 30 days, a product with a watch that has a target price (saved-search watches carry their max price), or a search price that changed in the last 7 days (`listings.search_changed_at`). **Everything else:** every 4 days on Brave, daily on SearXNG while its budget lasts. Order: high priority first, then never-searched, then oldest `search_checked_at`. **Budget per UTC day:** Brave = `ceil((monthlyCap − used before today) / days left in the month incl. today)` (`dailyBudget`; unspent days roll forward); SearXNG = `searxngDailyBudget`. Counted per day and source in `search_usage`, checked and counted in one statement; over it, the run stops and the rest waits (a claimed listing gets its old `search_checked_at` back). A listing is stamped at claim, so a crash can't hot-loop. SearXNG gets a `/healthz` probe per run; outcomes land in `search_health` (generic error text only). **Admin** shows the source, SearXNG's target host (never a token) and reachable / last error, "N listings covered · next search in X", how many are daily / due, and the month's (Brave) or day's (SearXNG) budget used.
- **Query:** `site:<retailer> "<product title>"` (quotes/control chars stripped, title ≤120 chars); when the title is missing or is just the store id (Amazon placeholders), `site:<retailer> <ASIN|external_id>`.
- **Deterministic matching (no AI)** — `sameProduct(listing.url, result.url)`:
  - the result URL must be http(s), not a shortener/redirector (`isRedirectLink`), and its **raw** host must already be the store (a redirector is never unwrapped into a match);
  - after `cleanUrl`, `retailerOf(result) === retailerOf(listing)` exactly (so `walmart.com.evil.example`, `evilwalmart.com`, `shop.walmart.com`, `amazon.co.uk` vs `amazon.com` never match), same port;
  - the same product id: **Walmart** `/ip/[slug/]<digits>`; **Target** `?preselect=<tcin>` else `/A-<tcin>`; **Best Buy** `?skuId=` else `/sku/<id>` else `/<id>.p` else `/product/<slug>/<code>` (same kind and value on both sides); **Amazon** the ASIN (`amazonAsin`); **any other store** the exact same path (trailing slash ignored, query ignored, `/` never matches). Either side without an id → no match.
  - **Price** only from that result: a structured `price` in the instance currency if the source gave one, else its own title and snippets. Only the instance currency's symbols/code count. Amounts after was/reg/list/MSRP/compare/save/over/orders/shipping/credit/from/starting at/up to, before off//mo/per month/or more/+, or in a price range are not the price. Then: exactly one distinct amount marked current (now/sale/current/our price/price:) wins; else exactly one distinct remaining amount; anything else is skipped. "Out of stock"/"sold out"/"currently unavailable" → `in_stock = false`. No match or no clear price → no point. Never a price from a different result.
- **Storage (migration 013):** `price_points.source` ∈ `page|search` (default `page`); the fallback writes a normal point with `source = 'search'`, so history, verdicts and `onPriceChange` alerts work unchanged (one event per change, merged placeholders included). The listing keeps its page status: the fallback is never a status flip. Also `listings.fail_reason`, `listings.search_checked_at`, `listings.search_changed_at`, `search_usage(day, source, queries)`, `search_health(source, ok_at, error, error_at)`.
- **Deal stats:** `PRICEABLE` also accepts a fresh (`T.staleErrorDays`) search point whatever the page status. `DealStats.current`/`otherRetailers[]` carry `viaSearch?: true`; a search-priced `current` adds a reason ("…comes from search results, not a page check, so it may lag the store"); the stale-check reason isn't used for search points. `ItemProduct.viaSearch`, `ProductPage.listings[].viaSearch`, `MyListingRow.viaSearch` drive "via search · may lag".
- **R1 / untrusted data.** Search results are data only: strict parsing, ≤20 results, ≤2048-char URLs, ≤1000-char strings, ≤6 snippets, never rendered as HTML. **No URL from a result ever becomes a link.** `vouchedUrl` now counts only `source = 'page'` points (product page, Tracking, AI catalog cards), so a search price never makes a listing's own URL clickable either. Images and every other field are ignored.
- **Failure reasons.** `listings.fail_reason` ∈ `blocked|robots|no_product|too_large|redirect|not_found|network|http|amazon` (`failReasonOf`, by error type; set on every failure, cleared on success; 013 backfills Amazon/too-large/blocked). `ProductPage.listings[].failReason`, `MyListingRow.failReason`; `ProductPage.searchFallback` / `MyListingRow.searchFallback` = the fallback can produce prices (SearXNG chosen, or Brave with a key). The UI shows a plain reason and, for eligible listings, "Prices come from search results instead" or "Turn on search prices in Admin" (members: "An admin can turn on…").
- **Trade-offs (README honest limits).** SearXNG **scrapes upstream engines, which their terms prohibit**; they rate-limit and CAPTCHA it (SearXNG then suspends that engine), so coverage varies; a live check (2026-12-01, 16 products on Walmart/Target/Best Buy/Amazon) got access denied from Google and CAPTCHAs from DuckDuckGo, so only Bing answered: 9/16 returned the product's own page, 0 of those snippets carried a price (2 results in total had any `$`, both non-product pages). Brave is the ToS-clean alternative with a hard monthly cap. Search prices lag the store and coverage is partial (many snippets carry no price, several prices, or a variant's). Exact-path matching ignores the query string, so a Shopify `?variant=` listing can match its parent page's snippet. The product title and store domain leave the box.
- **Review fixes (supersede the lines above where they differ).**
  - **Off by default:** `search_fallback.source` defaults to `off`; `searxng` is behind the compose profile `search` (`docker compose --profile search up -d`), and the worker's `depends_on` has `required: false`. Admin and README call it experimental (snippets rarely carry prices).
  - **M1:** a search that throws (including SearXNG answering no results while engines are unresponsive, `SearchUnavailable`) restores the listing's `search_checked_at`, refunds the `search_usage` count and ends the run.
  - **M2:** `error` listings with a `page` point younger than `T.staleErrorDays` aren't searched; a search point following a still-fresh page point emits no `PriceChange`.
  - **M4:** multi-buy ("2 for $10", "3/$10"), symbol-less ranges ("$10 - 20"), malformed cents ("$19.9") and unit prices ("/count", "/oz", "/lb", "/ea", "/ct", "per …") are not prices.
  - **L1/L2:** a URL whose path id and query id disagree (Target `A-…` vs `preselect`, Best Buy `.p` vs `skuId`) never matches; shortener/redirector result URLs are refused before `cleanUrl`.
  - **L3:** search points are priceable for `SEARCH_POINT_FRESH_DAYS` (longest cold interval + 1 = 5 days) and never on `gone` listings.
  - **L4/L5:** `entrypoint.sh` makes a fresh key each boot (memory only, no volume), refuses to start unless it's 64 hex chars; the container runs as the image's `searxng` uid 977 (verified on the pinned image) with tmpfs over `/tmp`, `/etc/searxng` and `/var/cache/searxng`.
  - **L6:** `SEARXNG_URL` / `SEARXNG_TOKEN` live in `.env.worker` (worker only); the worker records the target host in `search_health.target` for Admin. With a token, use https or an IP literal.
  - **L7:** the SearXNG dispatcher uses `isGlobalOrLan` (safeFetch): `isGlobalUnicast` plus RFC 1918 / CGNAT / loopback / ULA only, so v4-embedding v6 (mapped, compatible, NAT64, 6to4, Teredo), `0.0.0.0/8`, `::` and metadata stay refused.
  - **L9:** the collapsed rail keeps `overflow-y: auto`; its tooltips are one `position: fixed` label placed on hover/focus.
  - **L10:** `searchFallbackOn` = Brave with a key, or SearXNG with a health OK in the last hour and no newer error; `UnsafeTargetError` maps to `fail_reason = 'network'`.
- **UI (web):** the sidebar is slimmer (196 px) and can collapse to a 60 px icon rail on wide screens (`localStorage pk_side_collapsed`; links keep an `aria-label`, tooltips on hover and focus); the phone drawer is unchanged.

## v0.21 (page headers, web product search)
- **Page request headers.** Page requests (politeFetch: robots.txt, product pages, images) send standard `Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8`, `Accept-Language: en-US,en;q=0.9` and `Accept-Encoding: gzip, deflate, br`; the UA stays honest (`Pricekin/… (+self-hosted price tracker)`), and nothing else is added (no browser UA, no fingerprint tricks). Bodies are decoded before safeFetch's byte cap, so `MAX_HTML_BYTES` bounds decoded bytes (a compression bomb aborts at the cap).
- **Walmart.** Its JSON-LD carries no Product, so the JSON-LD adapter falls back to the page's own item in `__NEXT_DATA__` (`props.pageProps.initialData.data.product`), only when its `usItemId` equals the URL's `/ip/<id>` (never a carousel item), price `priceInfo.currentPrice.price` in the instance currency, bounded to 2 MB of script text.
- **Web product search (Ethan, 12-01).** **These override anything above that conflicts** (v0.20 R1 "No URL from a result ever becomes a link", v0.20 L6 worker-only SearXNG env, the "search_net shared only with worker" line). Search finds products anywhere on the web, without AI and without API keys: SearXNG **finds** pages, our page check (`checkProductUrl`) **verifies** price and image where the store allows it.
  - **Pipeline (`src/lib/search/web.ts`, `webSearch`).** The caller's own query (control/format chars dropped, whitespace collapsed, ≤120 chars, nothing added) → the existing `searxngSource` (same pinned dispatcher, 10 s, 1 MB) → `filterProductHits` → at most **6** `checkProductUrl` calls, **3 at a time**, inside a 25 s wall clock (robots and host spacing as always). **Amazon is never page-fetched** (v0.18). Stores known to wall checks are skipped: the static list `target.com, bestbuy.com, costco.com, homedepot.com, lowes.com` (Walmart is not on it: it serves pages to standard headers), or a retailer where the viewer's visible listings (A7) include one `blocked` / `fail_reason ∈ blocked|robots` and none `ok`. A check failure leaves the result unverified. Result `{ verified: AiCard[], unverified: WebHit[], trouble }`; verified cards are the existing page-card shape (image via S2, title, price, retailer, stock); `WebHit = { url, title, retailer, camelUrl, why: amazon|blocked|failed|unchecked }` (title = the result's title, plain text, ≤200 chars).
  - **Product-URL filter (`src/lib/search/webFilter.ts`, pure).** http(s), default port, dotted non-IP host, no credentials; refuse (never unwrap or strip) anything `isRedirectLink` or `hasAffiliateParams` flags (R1); `cleanUrl` may not change the retailer. Keep only product pages: Walmart `/ip/[slug/]<id>`, Target `/p/[slug/]-/A-<tcin>`, Best Buy `/site/[slug/]<sku>.p` (a disagreeing `?skuId=` drops it), `/site/sku/<id>`, `/product/<slug>/<code>`, Amazon `/dp/<ASIN>` on amazon.com/.ca/.co.uk/.com.au only; any other store a `/p/`, `/product/`, `/products/` (Shopify, also under `/collections/…`) or `/item/` path with no category/search/review/blog-like segment (`search`, `s`, `c`, `category`, `browse`, `blog`, `reviews`, `compare`, `deals`, …). Known stores' other pages (browse, search, reviews) are dropped. Lookalike hosts are their own retailer (`retailerOf`), never the store. Dedupe by store + product id; ≤12 kept.
  - **R1 exception (links).** A search-found URL nobody checked may render as a link only via `linkableWebUrl`: https, default port, host exactly `amazon.com|walmart.com|target.com|bestbuy.com` or its `www.`, a product page by the filter, already canonical (`cleanUrl` changes nothing: no tracking params, `/ref=`, fragment), no redirector, no affiliate params; rendered `rel="noopener noreferrer nofollow"`. Every other unchecked URL is plain text (host + path, capped), never an `href`. Verified pages link to the page we checked (as v0.17 cards). `vouchedUrl` is unchanged.
  - **UI.** Search page: an "On the web" section beside the catalog results, with or without AI; it runs only on an explicit Search (a POST that spends budget; a `?q=` link shows a "Search the web for this" button instead). "Searching the web…" while it runs; `trouble` shows as a note ("Web search engines are rate-limiting right now…" when SearXNG answers no results with unresponsive engines, `SearchUnavailable`; "isn't reachable" on other errors; "budget is used up"). Verified cards: Track + Add to wishlist; unverified: title, retailer, "Price not available: this store blocks automatic checks" (or Amazon / couldn't read / not checked), camelcamelcamel for Amazon, Add to wishlist. Add to wishlist = the normal `POST /api/items {title, url}`.
  - **API.** `POST /api/search/web {q}` (user, `expensive` tier, H5). `POST /api/items/:id/store-links/web` (owner of the active item, else 404; `expensive`): the same pipeline on the item's title; nothing is written until the owner picks a result (`PATCH /api/items/:id {url}`). `GET/POST …/store-links` gain `webReady`. Both 404 when web search is off or not configured.
  - **Limits.** Per user: the `expensive` tier plus **30 web searches per hour** (in-process, single Next process as H2; 429 `rate_limited`). Every web search counts one query against SearXNG's daily budget in `search_usage` (`source = 'searxng'`, `searxngDailyBudget`), shared with the background fallback; a search that throws is refunded. **Interactive first:** the background fallback stops at **80 %** of SearXNG's daily budget (`backgroundBudget`). No 8 s spacing for interactive queries; at most **2** in flight to SearXNG from the app.
  - **Process access (partly reverses L6).** Interactive search runs in the **app**, so `.env.worker` is renamed **`.env.search`** and loaded by both app and worker (never `.env.app`); the app joins `search_net` (internal: app, worker, searxng). The SearXNG dispatcher (S1 exception) is unchanged. The app treats web search as **configured only when `SEARXNG_URL` is set** in its env (no compose default), so an unconfigured box shows no web section.
  - **Admin.** Integrations → Search prices → "Web product search": status (Not configured / On / Off / On · unreachable, from a live `/healthz` probe from the app), host (never a token), and a toggle (`app_settings.web_search = { enabled }`, **default on**; `GET/PUT /api/admin/web-search`, admin, PUT + step-up, audited `settings.web_search`). The copy says search text and item titles go to search engines through SearXNG.
  - **Privacy.** Only the caller's own query or their own item's title is ever sent; never other users' data. Results are untrusted: plain text, capped, never HTML.
- **Review fixes (v0.21, supersede the web-search lines above where they differ).**
  - **M1 (R1):** an unchecked result never links its search URL: `linkableWebUrl` rebuilds it from the product id (`https://www.walmart.com/ip/<id>`, `https://www.target.com/p/-/A-<tcin>`, `https://www.bestbuy.com/site/<sku>.p?skuId=<sku>`, `https://www.amazon.<tld>/dp/<ASIN>` for amazon.com/.ca/.co.uk/.com.au); Best Buy `/product/<slug>/<code>` has no sku and stays text. `cleanUrl` strips `afid`, `clkid`, `veh` (affiliate: also `hasAffiliateParams`) and `msockid`, `lnm`, `sourceid` (trackers only).
  - **M2 (R1):** Add to wishlist / Use this link appear only on verified cards (saving the checked, cleaned URL) and on linkable hits (saving the rebuilt URL). Plain-text hits have no save action.
  - **M3 (H6):** Next binds only its `edge` address (see H6). **The app process now holds `SEARXNG_TOKEN`** (`.env.search`), like the worker.
  - **L1:** politeFetch refuses any hop to an Amazon host (`isAmazonHost`), so a redirect into Amazon is never followed (`fail_reason = 'redirect'`).
  - **L2:** the generic rule drops editorial/review hosts (`*.substack.com`, medium.com, soundguys.com, rtings.com, nytimes.com, cnet.com, techradar.com, tomsguide.com, pcmag.com, theverge.com, …), and a checked page whose JSON-LD offer `url` (else `seller.url`) is on another store (`CheckedPage.offerRetailer`) is dropped. Generic markers also include Lowe's `/pd/`, eBay `/itm/`, Etsy `/listing/`; `shop`, `brand(s)` and `c` no longer disqualify a path (Apple `/shop/product/`, B&H `/c/product/`).
  - **L3:** the 30/hour cap is replaced by a per-user daily share: `max(20, floor(25 % of searxngDailyBudget))` web searches per UTC day (in-process, 429 `rate_limited`); searches that fail or hit the global budget don't count.
  - **L4:** the wait for one of the 2 SearXNG slots ends with the request's signal or after 10 s ("Web search is busy right now"). Worst case ≈ 10 s wait + 10 s search + 25 s checks + 8 s images; the UI says "up to a minute".
  - **L6:** the Walmart `__NEXT_DATA__` fallback matches the final URL after redirects.
  - **Nits:** one undici Agent per SearXNG base URL; `searchSchedule` uses `backgroundBudget` for "next search" both ways; camelcamelcamel links use each store's own site (`uk.`, `ca.`, `de.`, `fr.`, `it.`, `es.`, `au.`; amazon.com/amzn.com → camelcamelcamel.com), other Amazon stores get none (`camelUrlForAsin`, also `externalHistoryFor`).

## v0.22 (Amazon product pages, Ethan, 12-01)
**These override anything above that conflicts** (v0.18 "Amazon is never fetched" and its `unsupported` Amazon rule, v0.20's Amazon line in "Why", v0.21 web-search "Amazon is never page-fetched", v0.21 L1, S1's 2 MB cap for Amazon pages only).
- **Rule.** Amazon product pages are read like any other public page (robots honoured, honest UA, 12 h cadence, no CAPTCHA solving); only `/dp/` product pages. Same `politeFetch` as every store: Pricekin's own UA and the v0.21 standard `Accept` / `Accept-Language` / `Accept-Encoding` headers, nothing else; robots.txt per origin; host spacing unchanged. R1 unchanged: `cleanUrl` strips `tag` and the rest, no affiliate tag ever.
- **Which pages (`src/lib/ingest/cleanUrl.ts`).** Read stores `AMAZON_READ_STORES`: amazon.com (USD), .ca (CAD), .co.uk (GBP), .com.au (AUD), .de/.fr/.it/.es (EUR). `amazonProductUrl(url)`: a `/dp/`, `/gp/product/` or `/gp/aw/d/<ASIN>` URL on one of them (`www.`/`m.`/`smile.` or bare) → `https://www.<store>/dp/<ASIN>`, the only URL fetched; else null. **Every hop** (politeFetch, pages and robots.txt): an Amazon host is reachable **only** from a fetch the Amazon adapter started at its canonical URL (`PoliteOpts.amazon`, never passed to safeFetch), on that same host, on `[/<slug>]/dp/<ASIN>[/]` (any query; robots.txt hops: `/robots.txt` only). Every other fetch (third-party pages that redirect into Amazon, images, robots of other stores) refuses any Amazon hop before requesting it (`SafeFetchError redirect`), as v0.21 L1 did; so does a hop to another Amazon store, a sign-in, cart or `/dp/shipping/`. Any other Amazon listing (non-product paths, other stores, or a store whose currency isn't the instance currency: `amazonUnread`) stays `unsupported` with `fail_reason = 'amazon'`, never fetched; Check again is 409 for those.
- **Adapter (`src/lib/ingest/adapters/amazon.ts`, picked first by `pickAdapter`).** The store's currency must equal the instance currency (else nothing is fetched, `no_product`). Page read with its own cap `AMAZON_MAX_BYTES` = 3 MB decoded (pages run ~2 MB; over it → `PageTooLargeError`), parsed only from `id="dp"` (else 256 KB before `#productTitle`) for 1.5 MB, with `indexOf` slicing and small anchored regexes on bounded slices only.
  - **ASIN:** the buy box's hidden `<input id="ASIN">` must equal the URL's ASIN, else no data.
  - **Title:** `#productTitle` text, entity-decoded, H10-cleaned, ≤300.
  - **Price:** only the price-to-pay: the **earliest** `a-price` span whose class has `priceToPay`, `apexPriceToPay` or `apex-pricetopay-value` in `#corePriceDisplay_desktop_feature_div` (else `#corePrice_feature_div`, `#corePrice_desktop`), read only inside that one element (nested spans counted, ≤2000 chars): its `a-offscreen` text, else `a-price-symbol` + `a-price-whole` + `a-price-fraction`; and the buy box's JSON (`.twister-plus-buying-options-price-data` → `desktop_buybox_group_1[0]`, `buyingOptionType` NEW, `priceAmount`). JSON present but rejected (unparseable, not NEW, e.g. subscribe-and-save) → no price. If both exist they must agree; the symbol must be the store's own (`$`, `£`, `€`, `CDN$`, `A$`…). List / Typical / Was (struck `a-text-price`), per-unit, subscribe-and-save and other sellers' offers are never read. Ambiguous or missing → no data (`no_product`), never a guess. `listPriceCents` null.
  - **Stock:** the first `#availability` span ("Currently unavailable" / "out of stock" → false). **Image:** `#landingImage` `data-old-hires`, else the MAIN `colorImages` `hiRes`, else the largest `data-a-dynamic-image`; only `https://m.media-amazon.com/images/…`, downloaded through S2 as always.
  - **Robot check:** a page without `#productTitle` containing `Robot Check`, `/errors/validateCaptcha` or `api-services-support@amazon.com`, an HTTP **503** from the product page (Amazon's automated-access answer; the body isn't read), or a redirect hop to `/errors/validateCaptcha` → `RobotCheckError` (a `BlockedError`, message "Amazon showed a robot check; we don't solve those"): the listing is `blocked` at once (`fail_reason = 'blocked'`, never due), never retried or solved; the search fallback covers it. The final URL must stay on the canonical store (`retailerOf`), else no data. `checkProductUrl` → `blocked`, and it then skips that Amazon store for 12 h (an in-process marker, plus any listing there parked `blocked`/`blocked` in the last 12 h).
- **Cadence (`check.ts`).** `AMAZON_CHECK_INTERVAL_MS` = 12 h, jittered up to +20 % only; error backoff is at least 12 h too. Check again is 409 for an Amazon page checked in the last 12 h. An Amazon listing (ASIN as `external_id` since v0.18) enriches its placeholder product (title, image) on its first **page** price, even when it already holds search prices.
- **Track / web search.** `trackUrl` creates readable Amazon listings `ok` and due now (still keyed by ASIN); unreadable ones `unsupported`. Web search checks Amazon `/dp/` results like any page (`why: 'amazon'` now means a store we don't read); viewer-blocked rules apply as for any store.
- **Migration 014.** Listings 012 parked as `unsupported` on the read store of the instance currency (`app_settings.currency`, default USD) whose URL **path** is a product path → `ok`, `fail_count = 0`, `too_large_count = 0`, `fail_reason = null`, due now. A currency changed later is handled by the checker (it parks unread Amazon listings; it never revives them).
- **UI.** Amazon items show price, image and verdict like any store; the camelcamelcamel history link stays as an extra ("Amazon price history on camelcamelcamel"). The "Amazon blocks automatic price checks" note is gone; an Amazon listing `blocked` with `fail_reason = 'blocked'` says "Amazon showed a robot check or refused automated requests…" (robots.txt keeps its own reason; a robot check and a 403/429 park share `fail_reason`, so the text names both); an unread Amazon link lists only the stores of the instance currency (product page: `deal.currency`; elsewhere the UI assumes USD, as `money()` does), and a wishlist item with one says "Price unavailable".
- **Types (frozen, lead):** `Adapter.name` gains `'amazon'` (adapters/types.ts). `ListingStatus`'s doc comment in types.ts still says "never fetched (Amazon product pages)"; it now means Amazon pages Pricekin doesn't read.

## v0.23 (store comparison, Ethan, 12-01)
"Find the same item at other stores and compare prices." **These override anything above that conflicts** (C2-3 "never listing writes" in the web process, for "Add this store" only; the A7 30-day publication and v0.10 grabber alerts, for attached listings).
- **Identifiers (adapters, migration 015).** Adapters return optional identity hints: `gtin` (digits only, GTIN-8/12/13/14 with a valid GS1 check digit, `normalizeGtin`; never a single repeated digit such as all zeros, never a restricted-circulation number: as GTIN-13 `020–029`, `040–049`, `200–299`, i.e. also UPC number systems 2 and 4), `mpn?`, `brand`. Sources: JSON-LD `gtin`/`gtin8`/`gtin12`/`gtin13`/`gtin14`, `mpn`, `brand.name`/`brand`; Shopify variant `barcode`, `vendor`; Walmart `__NEXT_DATA__` `upc`, `brand` (its `model` is a series name like `IDEAS`, never an MPN); Amazon the `#bylineInfo` brand only. `CheckedPage` carries `gtin`/`brand`/`model`/`mpn`.
- **Migration 015.** `products.mpn` (1–120 chars); `listings.page_gtin` (the GTIN that listing's own page last gave, not unique, for matching only: never a merge key, never publishes); `listings.origin` (`track` default | `attach`). `products.gtin` stays the v0.6 trusted, unique merge key. **Fill rule (M1):** `products.mpn`/`brand` are filled only while empty and only from a placeholder's own first page (`attachProduct` enrichment) or an admin-trusted retailer's page (`trusted_retailers`); never from an attach or any other page. Every successful check records its GTIN on its own listing (`page_gtin`).
- **Match rules (`src/lib/search/identity.ts`, pure, no AI).** **Exact** = equal GTINs (compared as GTIN-14) or the same brand (both given) + the same **usable MPN** (≥4 chars squashed, with a digit; case- and punctuation-insensitive). If both GTINs are valid and differ, anything short of that brand + MPN match is **Possible** (colour/size variants carry their own UPCs). **Likely** = the same brand plus a shared **model token**: letters and digits mixed, ≥4 chars after dropping inner `-`/`.` (`WH-1000XM5` → `wh1000xm5`), or a bare number of ≥5 digits not followed by a unit/count word (`21371`, not `1000 Piece`, `10000 mAh`); never a size, unit, count, ordinal, year or dimension. Same brand = both given and one's words start the other's, or one side has none and its title starts with the other's brand; two different brands are never Likely. **Possible** = anything else that verified: shown collapsed under "Other results", never compared, never attachable.
- **Compare (`POST /api/products/:id/compare`, user, `expensive`, H5; `compareStores`).** POST only. 404 when web search is off/unconfigured or the product isn't visible (v0.9 A7). Identity: the trusted `products.gtin`, else a `page_gtin` from a listing the viewer created or tracks; brand/MPN/model from the product. **≤2 SearXNG queries**: `"<gtin>"` when known, then brand + MPN/model + the title's first 8 words (both run). The user's daily share must cover every query up front: none left → 429; fewer left → only those run, with a `trouble` note; a share that runs out mid-compare keeps the first query's results. Each query counts against SearXNG's daily budget (refunded on failure), 2 in flight. Candidates: `filterProductHits` → drop retailers among the viewer's **visible** listings of this product (A7; another user's invisible listing never excludes or reveals a store), unread Amazon stores, wall-known stores → ≤6 `checkProductUrl`, 3 at a time, 25 s. Rows: checked URL, title, store, price, stock, tier, verdict (only when that URL is a listing visible to the viewer), `diffCents` vs the viewer's current best, `cheapest`. `trouble` may accompany results. Writes nothing.
- **Add this store (`POST /api/track {url, productId}`; `attachListing`).** 404 when web search is off or the product isn't visible (nothing checked). Takes one unit of the user's web-search daily share. The page is checked again server-side and re-scored: Possible, an offer selling on another store or an unreadable page → 409; a retailer already among the viewer's visible listings of this product → 409. Then `trackUrl` with the product as target: a new listing on THIS product, or the viewer's tracker on an existing listing of this product; all tracking caps (`track_limit` 409, daily, global); a URL tracked as another product → 409 (never merged or moved). A new listing gets `origin = 'attach'`, its page GTIN, and the fresh check as a `page` price point (C2-3 exception); it never fills product identifiers. Audited `user.listing_attach`, `meta.via = 'compare'`, in the same transaction (a failed audit writes nothing). The UI never says "via compare".
- **H1: attached listings stay private.** A page author controls every field the match scores, so an `origin = 'attach'` listing is visible only to its creator and trackers: it is excluded from the 30-day publication (`visibleListing`), so other viewers never see it in Retailers, best price, verdicts, history or search, and it never sends grabber/implicit price-drop alerts (`onPriceChange`). Both go through `publishedListing` (`src/lib/deals/visibility.ts`). **Only exception (published like a tracked listing):** its retailer is in `trusted_retailers`. A page GTIN never publishes anything, even when it equals the product's trusted `products.gtin` (the product page shows that GTIN, so any page can copy it); `listings.page_gtin` is for matching only.
- **UI (web).** Product page: a full-width "Compare stores" panel (only when web search is on) with the privacy line; a table Store · Price · Stock · Match (Exact/Likely) · Deal (or "No history") · vs best, the cheapest in stock marked, "Add this store" per row; "Other results (N), may be a different product" collapsed; empty, trouble, partial-share and budget notes. Store links are the checked pages (R1). My wishlist: active items linked to a product get the same action. Added stores appear in the product's Retailers list at once (for the viewer).
- **Budget and privacy.** Only the product's title and identifiers (GTIN, brand, MPN/model) are sent to search engines through SearXNG, never user data. Same limits as v0.21 web search.

## Definition of done (every role)
Own colocated tests green, `npm run typecheck` + `npm run lint` clean, gitreach_finish verdict in the `done` message. UI: no text overflow at the longest real string at 320 px wide; axe clean; signature-ui style.
