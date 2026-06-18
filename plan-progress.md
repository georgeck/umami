# Migration Progress Tracker

Status legend: `[ ]` pending · `[~]` in progress · `[x]` done · `[!]` blocked

---

## Phase 0 — Pre-flight (read-only verification)
- [x] 0.1. Confirmed: `@prisma/adapter-better-sqlite3@7.6.0` exists on npm; peer requires `better-sqlite3@^12.6.0`. Adapter class `PrismaBetterSqlite3`.
- [x] 0.2. DB file location: `file:./prisma/umami.db` for dev (configurable via `DATABASE_URL`); `/data/umami.db` for Docker.
- [x] 0.3. Baseline: `pnpm lint` = 1 pre-existing error in `scripts/seed-data.ts` (`isNaN` rule) + 8 warnings; `pnpm test` = 32/32 passing across 7 files.

## Phase 1 — Dependency swap (`package.json`)
- [x] 1.1. Removed `@prisma/adapter-pg`, `pg`, `@prisma/extension-read-replicas`
- [x] 1.2. Added `@prisma/adapter-better-sqlite3@^7.6.0` (resolved to 7.8.0), `better-sqlite3@^12.6.0` (resolved to 12.11.1)
- [x] 1.3. Kept `prisma`, `@prisma/client` at `^7.6.0`
- [x] 1.4. `pnpm install` regenerated lockfile; `better-sqlite3` native module built (added to `pnpm-workspace.yaml` `onlyBuiltDependencies`)
- [~] 1.5. Dockerfile PRISMA_VERSION reconciliation deferred to Phase 10.1 (broader Dockerfile rewrite)

## Phase 2 — Prisma schema rewrite (`prisma/schema.prisma`)
- [x] 2.1. Changed `provider = "postgresql"` → `provider = "sqlite"`
- [x] 2.2. Stripped every `@db.*` attribute across all 19 models (`@db.Uuid`, `@db.Timestamptz(6)`, `@db.Decimal(p,s)`, `@db.Char(2)`, `@db.VarChar(N)`, `@db.Integer`). Kept `Json`/`Json?` (Prisma 7 native on SQLite) and `Bytes` (→ BLOB).
- [x] 2.3. Preserved all `@map`/`@@map`/`@@index`/`@@unique([websiteId, visitId])`.
- [x] 2.4. No `@default(dbgenerated(...))`, `@@schema()`, or array types present.
- Verified: `pnpm prisma validate` → "The schema at prisma/schema.prisma is valid 🚀"
- Also created `.env` with `DATABASE_URL=file:./prisma/umami.db`.

## Phase 3 — Fresh migration baseline
- [x] 3.1. Deleted `prisma/migrations/` (19 PG migration dirs + `migration_lock.toml`)
- [x] 3.2. Deleted `db/postgresql/` entirely (incl. unused `data-migrations/`)
- [x] 3.3. Set `.env`: `DATABASE_URL=file:./prisma/umami.db`
- [x] 3.4. `pnpm build-db-client` → Prisma client generated for SQLite
- [x] 3.5. `pnpm prisma migrate dev --name init --create-only` → `20260617200212_init/migration.sql` (474 lines, pure SQLite DDL: TEXT/INTEGER/DATETIME/DECIMAL/BOOLEAN/JSONB/BLOB, no FKs)
- [x] 3.6. `pnpm prisma migrate deploy` → applied. Verified: 17 tables + `_prisma_migrations`.
- [x] 3.7. **Post-fix:** appended admin user seed `INSERT INTO "user" ...` (username `admin`, password `umami`) to the baseline migration. Original PG `01_init` had this seed embedded; it was lost during the fresh-baseline regen and surfaced as an "Unauthorized" error on first login attempt. DB reset + re-migrate verified.
- [~] 3.8. Re-seed demo data via `pnpm seed-data` after admin user is confirmed working.

## Phase 4 — Driver adapter & client wiring
- [x] 4.1. `src/lib/prisma.ts` `getClient()` — swapped `PrismaPg` → `PrismaBetterSqlite3({ url }, { timestampFormat: 'iso8601' })`. Removed `@prisma/extension-read-replicas` usage.
- [x] 4.2. Stripped replica/schema plumbing (`getSchema()`, `?schema=` parsing, `DATABASE_REPLICA_URL` branch).
- Verified: smoke test created a user via Prisma client AND via `rawQuery` — both round-trip `DateTime` as JS `Date` objects.

## Phase 5 — Core DB layer
- [x] 5.1. `src/lib/db.ts` — stripped ClickHouse dispatch; simplified `runQuery` to `return queries[PRISMA]()`. Removed `POSTGRESQL`/`CLICKHOUSE`/`KAFKA`/`KAFKA_PRODUCER` constants.
- [x] 5.2A. `rawQuery` — `{{param}}` rewriter now emits `?` placeholders (was `$n`); auto-expands array params into multiple `?`; drops `::cast` suffixes; removed `SET search_path` execution.
- [x] 5.2B. Rewrote 9 date/number helpers to SQLite dialect (`strftime`, `julianday`, `datetime(col, '+N units')`, `cast(... as integer)`).
- [x] 5.2C. Rewrote `mapFilter`: `= ANY(...)` → `in (...)`, `!= ALL(...)` → `not in (...)`, `ilike` → `like`, `~*` → `like` (fallback), inline `regexp_replace('^www.', '')` via `case when ... substr(...)`.
- [x] 5.2D. `pagedRawQuery` portable; only param-style change (handled by `rawQuery`).
- [x] 5.2E. `getSearchParameters` portable (`mode: 'insensitive'` is a no-op on SQLite).

## Phase 6 — Strip ClickHouse entirely
- [x] 6.1. Deleted `src/lib/clickhouse.ts`.
- [x] 6.2. Deleted `src/lib/kafka.ts`, `db/clickhouse/`, and the entire `db/` directory.
- [x] 6.3. Fixed `src/app/api/send/route.ts` — removed clickhouse import and `!clickhouse.enabled` guard.
- [x] 6.4. Stripped clickhouse imports + `clickhouseQuery` functions + `runQuery({...})` wrappers across all 50 files in `src/queries/sql/`.
- [x] 6.5. Grep cleanup verified: no residual `clickhouse`/`kafka`/`CLICKHOUSE`/`KAFKA` references outside scripts/ (Phase 9).

## Phase 7 — Rewrite `relationalQuery` SQL (~50 files)
- [x] 7.1. Top-level (`src/queries/sql/`) — 9 files (channel metrics, getValues, getWebsiteStats, getWeeklyTraffic, getActiveVisitors, getRealtimeActivity, getWebsiteDateRange; getRealtimeData needed no changes)
- [x] 7.2. `events/` — 17 files (`ilike`→`like`, `::uuid`→drop, `cast(... as bigint)`→`integer`, `getEventDataUsage`/`getEventUsage` left as `notImplemented` cloud-only)
- [x] 7.3. `sessions/` — 13 files (incl. `lower(left(language, 2))` → `lower(substr(language, 1, 2))`)
- [x] 7.4. `reports/` — 13 files (incl. `percentile_cont` JS fallback in 3 files: getPerformance, getPerformanceMetrics; regexp_replace → case/substr; concat → `||`)
- [x] 7.5. `pageviews/` + `performance/` + `replays/` — 7 files (incl. `distinct on (visit_id)` → window-function subquery)

## Phase 8 — Custom SQL functions registration
- [x] 8.1. Strategy: inline SQL transforms — no native function registration needed (adapter doesn't expose underlying `better-sqlite3` Database).
- [x] 8.2. `~*` regex → `like`; `regexp_replace('^www.', '')` → `case when ... like 'www.%' then substr(...) else ... end`; `concat(...)` → `||`. Grep-verified no residual PG function calls in any query body.

## Phase 9 — Supporting scripts
- [x] 9.1. `scripts/check-db.js` — swapped to `PrismaBetterSqlite3`, replaced `select version()` with `select sqlite_version()`, MIN_VERSION = `3.25.0`. Verified end-to-end: SQLite 3.53.2 detected.
- [x] 9.2. `scripts/check-env.js` — dropped `CLOUD_URL`/`CLICKHOUSE_URL`/`REDIS_URL` conditional block.
- [x] 9.3. `scripts/seed/index.ts` — swapped adapter, dropped `?schema=` parsing, updated error strings to `file:./prisma/umami.db`. Verified loads cleanly via `tsx ... --help`.
- [x] 9.4. `scripts/build-prisma-client.js` — no changes needed (engine-agnostic).

## Phase 10 — Docker & deployment
- [x] 10.1. `Dockerfile` — dummy URL → `file:/tmp/dummy.db`, PRISMA_VERSION `7.3.0`→`7.6.0`, swapped adapter to `@prisma/adapter-better-sqlite3`+`better-sqlite3`, added `python3 make g++` for native build, added `/data` volume + `DATABASE_URL=file:/data/umami.db`.
- [x] 10.2. `docker-compose.yml` — removed `db:` service, replaced DATABASE_URL with `file:/data/umami.db`, mount `umami-data:/data`, dropped `depends_on`.
- [x] 10.3. `cypress/docker-compose.yml` — same treatment: removed postgres service, switched URL, dropped `DATABASE_TYPE`.

## Phase 11 — Tests & validation
- [x] 11.1. No tests in the repo with PG SQL expectations — existing tests cover format/detect/charts/boards/match-configured-path (all engine-agnostic).
- [x] 11.2. `pnpm lint` = 1 error + 8 warnings + 10 infos (identical to baseline; no new issues introduced).
- [x] 11.3. `pnpm test` = 32/32 passing across 7 files (identical to baseline).
- [x] 11.4. Full `pnpm build` succeeds: 4 DB checks pass, Next.js compiles cleanly, all 57 routes generated.
- [~] 11.5. `pnpm dev` smoke test (manual) — not run in this session; recommend running before merge.
- [~] 11.6. `pnpm cypress-open` E2E — not run in this session; recommend running before merge.

## Phase 12 — Documentation
- [x] 12.1. `README.md` — DB requirements now mention SQLite 3.25+, `DATABASE_URL` format is `file:./prisma/umami.db`, Docker section mentions embedded SQLite + named volume.
- [x] 12.2. Created `.env.example` with `DATABASE_URL=file:./prisma/umami.db` and `APP_SECRET`.
- [x] 12.3. `AGENTS.md` — updated build/check-db description, environment section (removed cloud vars, added SQLite URL format), architecture notes (single-DB layer, datetime handling, SQLite limits: percentile_cont/distinct on/regex/concat/ANY).
- [x] 12.4. `CONTRIBUTING.md` — no Postgres references present (no changes needed).

---

## Log
- Phase 0 complete. Adapter confirmed available; baseline captured.
- Phase 1 complete. PG deps removed, SQLite deps added, native module built. Dockerfile bump deferred to Phase 10.
- Phase 2 complete. Schema rewritten and validated. `.env` created.
- Phase 3 complete. PG migrations wiped, fresh `20260617200212_init` baseline applied. 17 tables verified in SQLite.
- Phase 4 complete. Adapter wired; roundtrip smoke test passing.
- Phase 5 complete. `db.ts` simplified; `prisma.ts` fully rewritten (helpers, mapFilter, rawQuery rewriter).
- Phase 6 complete. ClickHouse/Kafka fully stripped from src/. 50 query files refactored.
- Phase 7 complete. All `relationalQuery` SQL translated to SQLite dialect. Tests still 32/32 green; lint baseline preserved.
- Phase 8 complete. Inline transforms replace custom SQL functions; no adapter escape hatch needed.
- Phase 9 complete. check-db, check-env, seed all swapped to SQLite adapter; check-db verified end-to-end (SQLite 3.53.2).
- Phase 10 complete. Dockerfile, docker-compose, cypress compose all migrated; native build deps + /data volume added.
- Phase 11 mostly complete. Lint baseline preserved (1 pre-existing err + 8 warnings); tests 32/32 green; full `pnpm build` succeeds (57 routes generated). Dev smoke + cypress E2E deferred (recommend running before merge).
- Phase 12 complete. README, .env.example, AGENTS.md updated; CONTRIBUTING.md needed no changes.
- Migration complete.

## Post-review fixes (second-opinion audit)

After committing the migration, a second agent reviewed the diff and surfaced
five issues. All five were verified against the source and fixed:

- **#1 (medium, regex filters):** `OPERATORS.regex`/`notRegex` were silently
  degrading to `LIKE` (`src/lib/prisma.ts:mapFilter`), so patterns like
  `^/docs` or `foo.*bar` stopped matching. Added `src/lib/sqlite-regex.ts`
  which wraps `better-sqlite3`'s `Database.prototype.prepare` to register a
  JS-backed `REGEXP` function on every internal Database the adapter creates.
  `mapFilter` now emits `column regexp ?` / `column not regexp ?`. Verified
  end-to-end: anchored (`^/docs`), exact (`^/about$`), alternation
  (`/(docs|blog)/`), character class (`/docs/[a-z]+`), and `notRegex` all
  return correct result sets through `/api/websites/:id/metrics`.
- **#2 (medium, percentiles):** Nearest-rank vs Postgres `percentile_cont`
  interpolation. Behavior is unchanged (documented as a SQLite limit in
  AGENTS.md); added a code-level rationale comment to
  `getPerformance.ts`, `getPerformanceMetrics.ts`.
- **#3 (low, count semantics):** `getPerformanceMetrics` count now reflects
  only rows with non-null metric values (matches the percentile sample size).
  Kept new behavior; added a comment documenting the change vs the old
  Postgres `count(*)`.
- **#4 (low, check-db PATH):** `node scripts/check-db.js` failed with
  `prisma: command not found` because `execSync('prisma migrate deploy')`
  relied on the pnpm-injected PATH. Switched to a path-resolved invocation
  (`resolve(__dirname, '..', 'node_modules', '.bin', 'prisma')`); verified
  `node scripts/check-db.js` runs standalone.
- **#5 (low, dead deps):** Removed `@clickhouse/client` and `kafkajs` from
  `package.json` — the source that imported them was deleted in Phase 6 but
  the deps were missed. `pnpm install` uninstalls both.

Validation after fixes:
- `pnpm lint` — 1 pre-existing error + 8 warnings + 10 infos (baseline preserved).
- `pnpm test` — 32/32 passing across 7 files.
- Direct `node scripts/check-db.js` — succeeds (was failing before #4).
- Dev-server smoke — all 5 regex/notRegex filter shapes return correct rows.

