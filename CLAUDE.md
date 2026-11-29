# Pricekin repo rules

- **The contract is law:** `docs/teamup/pricekin.md`. Rule IDs (A/C/H/S/N/R) are what reviews cite. Only the lead edits it; ask for changes.
- **Ownership:** see the contract's Ownership table. Stay in your paths. `src/lib/types.ts` is frozen: request additions from the lead with exact TS.
- **Security rules:** contract sections Access model, C-rules, H-rules, S-rules, A-rules. Highlights: every API export goes through `route()`; no server actions; no `dangerouslySetInnerHTML`; `process.env.APP_KEY*` only in `src/lib/crypto/**` (all three lint-enforced); all SQL parameterized; owner-facing reads never touch `grabs`; authz failures on items/groups/occasions/reveals are 404.
- **DB:** raw SQL via `query`/`tx` in `src/lib/db.ts`. New migrations are `db/migrations/NNN_name.sql` (lead). `db/bootstrap.sql` runs once per database as a superuser (extensions, roles, default privileges); migrations run as `pricekin_migrate` and are checksummed (never edit an applied one); the app connects as `pricekin_app` (DML only, `audit_log` insert/select only).
- **Server-only code:** modules that import `server-only` need the `react-server` condition outside Next (`npm run worker` passes it; vitest aliases it).
- **Tests:** `docker compose up -d db-test`, then `npm test` (vitest; `tests/globalSetup.ts` builds a fresh migrated DB). Also `npm run typecheck`, `npm run lint`. e2e: `npm run e2e`.
- **Dependencies:** depguard is initialized. Use `guard install <pkg>` / `guard ci`, never plain `npm install`. Exact pins only (no `^`/`~`); ask before adding any package.
