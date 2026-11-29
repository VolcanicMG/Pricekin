# Pricekin

Self-hosted price tracker that shows, with visible math, whether a price is good, plus shared family/friend wishlists where members grab items anonymously. Closed by default: every page needs a session, registration is invite-only.

Design and rules: [`docs/teamup/pricekin.md`](docs/teamup/pricekin.md).

## Dev quickstart

Needs Node ≥22, Docker, and `guard` (depguard) for installs.

```sh
cp .env.app.example .env.app       # app + worker env (DATABASE_URL as pricekin_app)
cp .env.db.example .env.db         # db container env (POSTGRES_PASSWORD, role passwords)
guard ci                           # never plain npm install
docker compose up -d db db-test    # db: app data, db-test: vitest (127.0.0.1:55432)
DATABASE_URL_MIGRATE=postgres://pricekin_migrate:...@127.0.0.1:5432/pricekin npm run migrate   # host; or in compose: docker compose --profile ops run --rm migrate
npm run dev
```

Env is split so each container sees only its own secrets: `.env.app` (app + worker), `.env.db` (db); `DATABASE_URL_MIGRATE` is held only by the one-shot `migrate` service (`profiles: [ops]`), passed from your shell. Networks: `edge` (nginx, app), `app_db` / `worker_db` (internal), `app_out` / `worker_out` (egress); nginx can't reach db and the worker can't reach app. `pricekin_app` has `statement_timeout` 5s and `idle_in_transaction_session_timeout` 10s (the worker may `set local` longer).

Database roles: the `db` container's first boot runs `db/bootstrap.sql` as the superuser (extensions, roles `pricekin_migrate` / `pricekin_app`, default privileges) and sets the role passwords from `PRICEKIN_MIGRATE_DB_PASSWORD` and `PRICEKIN_APP_DB_PASSWORD`. Migrations then run as `pricekin_migrate`. The app connects as `pricekin_app` (`DATABASE_URL`), which has DML only, no DDL, and only INSERT/SELECT on `audit_log`. For a database the container didn't create, run `db/bootstrap.sql` once as a superuser and set the two passwords yourself.

esbuild's install script is left unapproved; approve it with `guard approve` only if a build needs it.

Checks: `npm run typecheck`, `npm run lint`, `npm test` (needs `db-test`), `npm run e2e`. Worker: `npm run worker`.

## Honest limits

- **Anonymity holds against other app users only.** Anyone with database or host access can see who grabbed what. A second account needs an admin's approval, so an alt account needs the admin's help.
- **No self-hosted box stops a volumetric DDoS.** Put an upstream proxy (e.g. Cloudflare free tier) in front and enable the documented real-IP toggle.
- **Single Next process + single worker.** Rate limits are in-memory; running more than one Next process needs a shared store.
- **Deal verdicts start thin.** With under 30 days of history most verdicts are `unknown`; 90/365-day windows, fake-sale and seasonal checks switch on as data accumulates.
- **No email in v1.** Password resets are admin-issued links; emails are unverified.
- **A database dump contains emails, password hashes and grab identities.** Encrypt it (age) and keep it apart from `APP_KEY`.
