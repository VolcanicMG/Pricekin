# Pricekin

Self-hosted price tracker that shows, with visible math, whether a price is good, plus shared family/friend wishlists where members grab items anonymously. Closed by default: every page needs a session, registration is invite-only.

Design and rules: [`docs/teamup/pricekin.md`](docs/teamup/pricekin.md).

## Dev quickstart

Needs Node ≥22, Docker, and `guard` (depguard) for installs.

```sh
cp .env.example .env               # fill in values
guard ci                           # never plain npm install
docker compose up -d db db-test    # db: app data, db-test: vitest (127.0.0.1:55432)
npm run migrate                    # first run needs a superuser DATABASE_URL_MIGRATE (creates roles/extensions)
npm run dev
```

Checks: `npm run typecheck`, `npm run lint`, `npm test` (needs `db-test`), `npm run e2e`. Worker: `npm run worker`.

## Honest limits

- **Anonymity holds against other app users only.** Anyone with database or host access can see who grabbed what. A second account needs an admin's approval, so an alt account needs the admin's help.
- **No self-hosted box stops a volumetric DDoS.** Put an upstream proxy (e.g. Cloudflare free tier) in front and enable the documented real-IP toggle.
- **Single Next process + single worker.** Rate limits are in-memory; running more than one Next process needs a shared store.
- **Deal verdicts start thin.** With under 30 days of history most verdicts are `unknown`; 90/365-day windows, fake-sale and seasonal checks switch on as data accumulates.
- **No email in v1.** Password resets are admin-issued links; emails are unverified.
- **A database dump contains emails, password hashes and grab identities.** Encrypt it (age) and keep it apart from `APP_KEY`.
