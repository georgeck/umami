# AGENTS.md

Repo-specific guidance for AI agents working in the Umami codebase. Verify against the source if anything here looks stale.

## Database stack

- **SQLite-only** via Prisma 7 + the `@prisma/adapter-better-sqlite3` driver adapter. There is no Postgres/ClickHouse/Kafka code path anymore — `src/lib/clickhouse.ts`, `src/lib/kafka.ts`, and the entire `db/` directory were removed during the migration from PostgreSQL+ClickHouse.
- **Adapter class:** `PrismaBetterSqlite3` from `@prisma/adapter-better-sqlite3`. Constructed in two places: `src/lib/prisma.ts` (app runtime) and `scripts/check-db.js` + `scripts/seed/index.ts` (build/seed scripts). Always pass `{ timestampFormat: 'iso8601' }` as the second argument — raw SQL in `src/queries/sql/**` assumes ISO-8601 string wire format.
- **Native module:** `better-sqlite3` is a native binding. It must be in `pnpm-workspace.yaml` `onlyBuiltDependencies` so pnpm runs its `node-gyp`/`prebuild-install` step. Without this, the install silently skips the build and runtime fails with a generic module error.
- **Admin user seed:** the baseline migration `prisma/migrations/*/migration.sql` ends with an `INSERT INTO "user"` for the default admin (username `admin`, password `umami`, bcrypt hash `$2b$10$BUli0c.muyCW1ErNJc3jL.vFRFtFJWrT8/GcR4A.sUdCznaXiqFXa`). Prisma doesn't generate seed data from the schema — if you ever regenerate the baseline, you must re-append this insert manually or first-login will fail with `Unauthorized`.
- **Cloud-only features are stubbed:** `getEventDataUsage` and `getEventUsage` (in `src/queries/sql/events/`) call `notImplemented()` from `src/lib/db.ts`. These were ClickHouse-only and have no SQLite equivalent.

## Toolchain

- **Package manager: pnpm** (workspace file present; treat as single package). CI uses pnpm 10, Node 22. Node 18.18+ is the minimum.
- **No `typecheck` script exists.** `next.config.ts` sets `typescript.ignoreBuildErrors = true`, so `tsc` errors do **not** fail the build. Biome is the only static gate — run `pnpm lint` before claiming code is clean. Do not invent a `pnpm typecheck` command.
- TypeScript is `strict: true` but with `strictNullChecks: false` and `noImplicitAny: false` — null/any errors are intentionally not enforced.
- Path alias: `@/*` → `src/*` (configured in both `tsconfig.json` and `vitest.config.ts`).

## Common commands

```
pnpm install
pnpm dev            # Next.js dev server (Turbopack) on :3000
pnpm test           # vitest run (whole suite)
pnpm test src/lib   # run a single path/pattern
pnpm test:watch
pnpm lint           # biome lint . (read-only)
pnpm check          # biome check --write . (lint+format, writes)
pnpm format         # biome format --write .
pnpm seed-data -- --days 90 --clear   # generate demo analytics data
```

Cypress is the E2E runner (`pnpm cypress-open`); the scripts in `package.json` contain stray extra args, so prefer invoking `cypress` directly if they misbehave.

## Build requires either a database or `SKIP_DB_CHECK`

`pnpm build` runs (via `npm-run-all`):

```
check-env → build-db → check-db → build-tracker → build-recorder → build-geo → build-app
```

- `check-db` (`scripts/check-db.js`) **opens the SQLite file** at `DATABASE_URL`, requires SQLite ≥ 3.25.0, and runs `prisma migrate deploy`.
- To build without a DB, mirror CI: set `SKIP_DB_CHECK=1` **and** a dummy `DATABASE_URL=file:/tmp/dummy.db` (the env check still requires the var to exist).
- Docker uses a separate `pnpm build-docker` (skips `check-env`/`check-db`) and `pnpm start-docker` at runtime.

## Generated / gitignored code

A clean checkout is missing several artifacts that the source imports. Build them before expecting things to resolve:

- **Prisma client** → `src/generated/prisma` (`pnpm build-db`, i.e. `prisma generate` + esbuild bundle to `generated/prisma/client.js`). Imported throughout as `@/generated/prisma/client`. Schema generator output is configured in `prisma/schema.prisma`.
- **Tracker script** → `public/script.js` from `src/tracker/index.js` via `rollup.tracker.config.js` (`pnpm build-tracker`).
- **Recorder script** → `public/recorder.js` (`pnpm build-recorder`).
- **Geo data** → `geo/` (`pnpm build-geo`, downloads MaxMind/country/language data).
- **Components package** → `dist/` via `tsup.config.js` from `src/index.ts` (`pnpm build-components`). This is the separately-versioned `@umami/components` package (see `package.components.json`); `src/index.ts` is its barrel, not an app entrypoint.

`next-env.d.ts`, `.next`, `build`, `dist`, `generated`, `geo`, and `public/{script,recorder}.js` are all gitignored.

## Git remotes and branches

This repo is a fork. The local working branch carries a SQLite-only rewrite that does not exist upstream.

- **`origin`** → `https://github.com/umami-software/umami.git` (upstream, **fetch-only** — you cannot push here). Fetch from this to sync with upstream activity.
- **`fork`** → `git@github.com:georgeck/umami.git` (your fork, **push target**, SSH). Push all local work here.

Branch layout on `fork` (https://github.com/georgeck/umami):

| Branch | Contents | Purpose |
| --- | --- | --- |
| `dev` | Mirror of `origin/dev` (PostgreSQL+ClickHouse, 332+ commits ahead of `master`) | Tracks upstream development; PRs target this per `CONTRIBUTING.md`. Do **not** merge into `sqlite-migration`. |
| `master` | Mirror of `origin/master` (clean, at `c0ea3aefb Migrate tests to Vitest`) | Fork's default branch; kept in sync with upstream for fast-forward. |
| `sqlite-migration` | The SQLite migration work — 3 commits on top of `c0ea3aefb`: migration → post-review fixes → backported upstream security/correctness fixes | Active development branch. Local checkout is on this branch, tracking `fork/sqlite-migration`. |

Operating rules:

- **Stay on `sqlite-migration` for all SQLite-branch work.** Push to `fork` (not `origin`).
- **Never merge `origin/dev` into `sqlite-migration`.** Dev is the PG+ClickHouse stack the migration migrated *away from*. The audit in `plan-progress.md` confirmed a merge would require re-doing the entire migration (332 commits, 492 files, zero SQLite awareness upstream). If you need a fix from dev, cherry-pick the specific commit and translate any PG/ClickHouse SQL to SQLite — see the "Upstream audit" section of `plan-progress.md` for the four commits already backported this way.
- **Sync `fork/dev` with upstream** when needed: `git fetch origin && git push fork refs/remotes/origin/dev:refs/heads/dev --force`. Same pattern for `master`. Use the fully-qualified refspec — `origin/dev` is a remote-tracking ref, not a local branch, so `git push fork origin/dev:dev` will fail.
- **SSH auth** is configured for `github.com` as `georgeck` (`~/.ssh/id_ed25519`). The `fork` remote uses SSH; `origin` uses HTTPS (read-only is fine).

## Environment

- `.env` (gitignored, loaded via `dotenv` in configs and most scripts). **`DATABASE_URL` is required.** Format: `file:./prisma/umami.db` (or any `file:` URL pointing at the SQLite database location).
- `APP_SECRET` seeds hashing/crypto (`src/lib/crypto.ts`); falls back to `DATABASE_URL` if unset.
- Optional var: `CLIENT_IP_HEADER`. Cloud-mode vars (`CLICKHOUSE_URL`, `REDIS_URL`, `CLOUD_URL`, `KAFKA_URL`, `DATABASE_REPLICA_URL`) were removed when the project migrated from PostgreSQL+ClickHouse to SQLite-only.

## Architecture notes that aren't obvious from filenames

- **App Router route groups**: `src/app/(main)/` is the authenticated UI (dashboard, websites, teams, settings, admin); `src/app/(collect)/` holds the public pixel routes (`/p`, `/q`); `src/app/api/*` is the REST surface (`websites`, `teams`, `send`, `batch`, `realtime`, `reports`, `boards`, `links`, `pixels`, `auth`, `admin`, etc.).
- **Single database layer**: `src/lib/db.ts` exports `runQuery(queries)` which just calls `queries[PRISMA]()`. The old ClickHouse/Kafka dispatch is gone. There is no longer a `POSTGRESQL`/`CLICKHOUSE`/`KAFKA` constant on `db.ts` — only `PRISMA`. Files that used to wrap queries in `runQuery({ [PRISMA]: ..., [CLICKHOUSE]: ... })` now export the relational body directly. `src/lib/prisma.ts` is the SQLite engine layer and builds raw SQL with `{{param}}` tokens (rewritten to positional `?` args — do not use Prisma's own `Prisma.sql` tagged templates here). The rewriter auto-expands array params into multiple `?` placeholders (SQLite has no array type). Casts (`{{name::uuid}}` etc.) are accepted but ignored.
- **Datetime handling**: the `PrismaBetterSqlite3` adapter is constructed with `timestampFormat: 'iso8601'`, so `DateTime` columns round-trip as ISO-8601 strings on the wire but Prisma's client returns them as JS `Date` objects. Raw queries use SQLite `strftime()` for date bucketing and `julianday()`/`strftime('%s', col)` for arithmetic — there is no per-row timezone conversion (everything is UTC).
- **Query implementations** live under `src/queries/{prisma,sql}/`. `src/queries/prisma/` is pure Prisma client API; `src/queries/sql/` contains one file per analytics query as SQLite raw SQL.
- **Limits to be aware of when adding queries**:
  - SQLite has no `percentile_cont(...) within group (...)`. The performance reports (`src/queries/sql/reports/getPerformance.ts`, `getPerformanceMetrics.ts`, `src/queries/sql/performance/getPerformanceStats.ts`) fetch raw metric rows and compute percentiles in JS.
  - SQLite has no `distinct on (col)` — use `row_number() over (partition by ...)` window subqueries (SQLite ≥ 3.25).
  - SQLite has no POSIX regex operators (`~*`/`!~*`). For the app-level filter operators `regex`/`notRegex` exposed in the UI (`OPERATORS.regex` in `src/lib/constants.ts`, mapped in `src/lib/prisma.ts:mapFilter`), `src/lib/sqlite-regex.ts` registers a JS-backed `REGEXP` function on every `better-sqlite3` Database by prototype-patching `prepare`. The patch loads as a side-effect import from `src/lib/prisma.ts`. `regexp_replace('^www.', '')` is rewritten inline as `case when col like 'www.%' then substr(col, 5) else col end` because the host app never calls it as a free-form function.
  - `concat(a, b, ...)` must be written as `(a || b || ...)`.
  - `= ANY(arr)` / `!= ALL(arr)` are handled by the `{{param}}` rewriter, which expands array bindings into `?, ?, ?` placeholders.
- **Tracker** (`src/tracker/index.js`) is a standalone IIFE shipped to third-party sites; it is plain JS (not part of the Next app) and depends on `__COLLECT_API_HOST__` / `__COLLECT_API_ENDPOINT__` compile-time replacements injected by rollup.

## Conventions

- **Biome style**: single quotes, 2-space indent, line width 100, trailing commas everywhere, arrow parens only when needed, LF line endings. Imports are auto-organized by Biome (`assist.actions.source.organizeImports: on`).
- **Tests** (see `src/test/README.md`): Vitest, co-located with source as `*.test.ts(x)` under `src/`. Use `test`, **not** `it`. Render React components via `@/test/render`. Prefer accessible Testing Library queries (`getByRole`, `getByLabelText`, `getByText`); the test-id attribute is **`data-test`** (configured in `src/test/setup.ts`), not the default `data-testid`.
- **Git/PRs**: target the **`dev`** branch on upstream, not `master` (see `CONTRIBUTING.md`). PRs against `master` will be asked to retarget. Note: the SQLite migration work on `sqlite-migration` is **not currently PR-able upstream** — it would require re-doing the migration on top of latest `dev` (see "Git remotes and branches" above and `plan-progress.md`). Push `sqlite-migration` work to `fork` only.

## Notes

- `AGENTS.md` is tracked; `.claude`, `.agents`, and `CLAUDE.md` are gitignored — do not rely on instructions placed there persisting.
- **Migration history**: this branch was migrated from PostgreSQL+ClickHouse to SQLite-only. See `plan.md` for the original step-by-step plan and `plan-progress.md` for what was actually executed (both at repo root). Notable artifacts of the migration: the fresh `prisma/migrations/<timestamp>_init/migration.sql` baseline replaced 19 historical PG migrations; all `clickhouseQuery` functions and `runQuery({...})` dispatch wrappers were removed from `src/queries/sql/**`; `db/` directory was deleted entirely.
