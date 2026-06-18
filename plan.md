# Plan: Convert Umami from PostgreSQL to SQLite (Prisma)

## Scope decisions (locked in)
- **Adapter:** `@prisma/adapter-better-sqlite3` (sync, native, single-file).
- **Migrations:** Fresh SQLite baseline; delete the 19 Postgres migration directories.
- **Data:** Greenfield — no export/import step.
- **ClickHouse path:** Stripped entirely (`src/lib/clickhouse.ts`, all `clickhouseQuery` functions, KAFKA/CLICKHOUSE dispatch in `db.ts`, `CLICKHOUSE_URL`/`KAFKA_URL` env handling).
- **Postgres:** Removed entirely. No dual-DB branching.
- **Datetime wire format:** `iso-8601` (Prisma 7 default; more debuggable than `unixepoch-ms`). All raw SQL operates on ISO-8601 strings via SQLite `strftime`/`datetime()`.

## Cross-cutting technical constraints to honor
- ESM only (`"type": "module"`). The `better-sqlite3` native binding is CommonJS but consumed via the adapter.
- Biome is the only static gate (`pnpm lint`, `pnpm check`). `tsc` errors don't fail builds.
- Generated client lives at `src/generated/prisma/` (gitignored); bundled to `generated/prisma/client.js` via esbuild.
- `relationMode = "prisma"` stays — no DB-level FK constraints, identical to today.
- All raw SQL still flows through `prisma.rawQuery` / `prisma.pagedRawQuery` in `src/lib/prisma.ts`; only the dialect and placeholder style change.

## References
- PR #1292 (prior abandoned attempt): https://github.com/umami-software/umami/pull/1292 — validates datetime handling is the long pole; maintainer preferred per-dialect raw queries (moot for us since SQLite-only).
- Prisma SQLite docs: https://www.prisma.io/docs/orm/core-concepts/supported-databases/sqlite — adapter `PrismaBetterSqlite3`, type mappings, `timestampFormat` option.

---

## Phase 0 — Pre-flight (read-only verification)
0.1. Confirm Prisma 7 `prisma-client` generator emits a TypeScript client compatible with `PrismaBetterSqlite3`.
0.2. Decide DB file location convention: `file:./prisma/umami.db` for dev, configurable via `DATABASE_URL`.
0.3. Capture baseline: `pnpm lint` clean, `pnpm test` status — to compare against after.

## Phase 1 — Dependency swap (`package.json`)
1.1. Remove: `@prisma/adapter-pg`, `pg`, `@prisma/extension-read-replicas`.
1.2. Add: `@prisma/adapter-better-sqlite3@^7.6.0`, `better-sqlite3`.
1.3. Keep at `^7.6.0`: `prisma`, `@prisma/client`.
1.4. Run `pnpm install` to regenerate the lockfile.
1.5. Reconcile `Dockerfile` `PRISMA_VERSION="7.3.0"` drift to `7.6.0`.

## Phase 2 — Prisma schema rewrite (`prisma/schema.prisma`)
2.1. **Datasource:** change `provider = "postgresql"` → `provider = "sqlite"`. Keep `relationMode = "prisma"`.
2.2. **Strip every `@db.*` attribute** across all 19 models. Mapping:

  | Current PG type | New Prisma type | SQLite storage |
  |---|---|---|
  | `String @db.Uuid` | `String` | TEXT (UUIDs generated in JS) |
  | `DateTime @db.Timestamptz(6)` | `DateTime` | NUMERIC (ISO-8601 wire) |
  | `Json` / `Json?` (5 cols) | `Json` / `Json?` | JSONB (Prisma 7 native) |
  | `Bytes` (`SessionReplay.events`) | `Bytes` | BLOB |
  | `Decimal @db.Decimal(p,s)` | `Decimal` | DECIMAL |
  | `String @db.Char(2)` | `String(2)` | TEXT |
  | `String @db.VarChar(N)` | `String(N?)` | TEXT (advisory length) |
  | `Int @db.Integer` | `Int` | INTEGER |

2.3. Keep all `@map("snake_case")`, `@@map("table")`, `@@index(...)`, `@@unique([websiteId, visitId])`.
2.4. Verify no `@default(dbgenerated(...))`, `@@schema()`, or array types remain.

## Phase 3 — Fresh migration baseline
3.1. **Delete** `prisma/migrations/` entirely (19 directories + `migration_lock.toml`).
3.2. **Delete** `db/postgresql/data-migrations/` (not executed at runtime — grep-confirmed).
3.3. Set `.env`: `DATABASE_URL=file:./prisma/umami.db`.
3.4. `pnpm build-db-client` (`prisma generate`).
3.5. `pnpm prisma migrate dev --name init --create-only` → review generated SQL.
3.6. `pnpm prisma migrate deploy`; inspect `sqlite3 prisma/umami.db ".schema"`.
3.7. Re-seed via `pnpm seed-data -- --days 30 --clear` after Phase 9 lands.

## Phase 4 — Driver adapter & client wiring
Target call sites: `src/lib/prisma.ts:1,376,394`, `scripts/check-db.js:4,18`, `scripts/seed/index.ts:3,294`.

4.1. **`src/lib/prisma.ts` `getClient()`:**
   - Replace `import { PrismaPg } from '@prisma/adapter-pg'` → `import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'`.
   - Replace `new PrismaPg({ connectionString: url }, { schema })` → `new PrismaBetterSqlite3({ url }, { timestampFormat: 'iso-8601' })`.
   - Remove `DATABASE_REPLICA_URL` branch and `@prisma/extension-read-replicas` usage.
   - Remove `getSchema()` and `?schema=` URL handling.
4.2. Strip the `pg` schema object threaded through `getClient`/`rawQuery`.

## Phase 5 — Core DB layer
### 5.1 `src/lib/db.ts`
- Remove `CLICKHOUSE`, `KAFKA`, `KAFKA_PRODUCER` constants and the ClickHouse branch in `runQuery`.
- Simplify `runQuery(queries)` to return `queries[PRISMA]()`.
- `getDatabaseType()` becomes trivial (return `'sqlite'` or delete).

### 5.2 `src/lib/prisma.ts` — engine rewrite

**A. Parameter style (`rawQuery`):**
- Token regex `\{\{\s*(\w+)(::\w+)?\s*\}\}` stays.
- Rewrite emission: emit `?` for each token and discard `::cast` (SQLite has no `::`).
- Drop `SET search_path TO "schema"` execution.
- `$queryRawUnsafe` / `$executeRawUnsafe` remain (better-sqlite3 supports them).

**B. Date/number helpers — rewrite to SQLite dialect:**

| Helper | Current PG | New SQLite |
|---|---|---|
| `DATE_FORMATS` / `DATE_FORMATS_UTC` | `to_char` patterns | `strftime` patterns |
| `getAddIntervalQuery` | `field + interval 'N unit'` | `datetime(field, '+N unit')` |
| `getDayDiffQuery` | `f1::date - f2::date` | `cast(julianday(f1) - julianday(f2) as integer)` |
| `getCastColumnQuery` | `field::type` | `cast(field as type)` |
| `getDateSQL` | `to_char(date_trunc(unit, field at time zone tz), fmt)` | `strftime(fmt, field)`; drop `at time zone` |
| `getDateWeeklySQL` | `concat(extract(dow), ':', to_char(...))` | `strftime('%w:%H:%M', field)` |
| `getTimestampSQL` | `floor(extract(epoch from field))` | `cast(strftime('%s', field) as integer)` |
| `getTimestampDiffSQL` | `floor(extract(epoch from (f2 - f1)))` | `cast(strftime('%s', f2) - strftime('%s', f1) as integer)` |
| `getSearchSQL` | `column ilike {{param}}` | `column like {{param}}` |

**C. Filter mapping (`mapFilter`):**
- `column = ANY($n)` → `column in ({{p1}}, {{p2}}, ...)`.
- `column != ALL($n)` → `column not in (...)`.
- `ilike` / `not ilike` → `like` / `not like`.
- `~*` / `!~*` → SQLite `REGEXP` operator (registered JS function) or `like` with `%`.
- `regexp_replace(hostname, '^www.', '')` → registered JS-side `regexp_replace` function.

**D. `pagedRawQuery`:** portable; only param-style change.

**E. `getSearchParameters`:** `mode: 'insensitive'` is a no-op on SQLite (works).

## Phase 6 — Strip ClickHouse entirely
6.1. **Delete** `src/lib/clickhouse.ts`.
6.2. **Delete** any `src/queries/clickhouse/` directory and kafka-related files.
6.3. In every file under `src/queries/sql/`, **delete the `clickhouseQuery` function and `runQuery({...})` wrapper** — promote the `relationalQuery` body to be the function's direct return.
6.4. Drop `CLICKHOUSE_URL`, `KAFKA_URL`, `REDIS_URL`, `CLOUD_URL`, `DATABASE_REPLICA_URL`, `CLIENT_IP_HEADER` from `scripts/check-env.js` and docs.
6.5. Grep for residual imports of `clickhouse`, `kafka`, `redis` and remove.

## Phase 7 — Rewrite `relationalQuery` SQL in `src/queries/sql/` (~53 files)
Helpers from Phase 5B cover most constructs. Per-file notable work:

### 7.1 Top-level
- `getActiveVisitors.ts:23` — drop `{{websiteId::uuid}}` cast.
- `getChannelMetrics.ts`, `getChannelExpandedMetrics.ts`, `getValues.ts` — `regexp_replace`/`ilike`/`concat` → JS functions / `||`.
- `getWebsiteStats.ts` — `cast(... as bigint)` → `cast(... as integer)`.
- `getWeeklyTraffic.ts` — handled by `getDateWeeklySQL` rewrite.

### 7.2 `pageviews/`
- `getPageviewMetrics.ts:60` — **`distinct on (visit_id)`** → rewrite via `row_number() over (partition by visit_id order by id)` window function.
- `getPageviewExpandedMetrics.ts` — adapt `toPostgresLikeClause`/`toPostgresGroupedReferrer` helpers.

### 7.3 `events/` (17 files)
- `getWebsiteEvents.ts` — `ilike` → `like`.
- `getWebsiteEventStats.ts:37` — `cast(... as bigint)` → `cast(... as integer)`.
- `getSessionMetrics.ts:45` (sessions/) — `lower(left(language, 2))` → `lower(substr(language, 1, 2))`.

### 7.4 `reports/` (14 files) — heaviest rewrite
- `getRetention.ts` — CTEs work in SQLite; date ops via helpers.
- `getFunnel.ts` — `interval`/`ilike`/`exists` all covered.
- `getJourney.ts:123` — window function works in SQLite; `coalesce`/`nullif` exist.
- `getAttribution.ts` — `regexp_replace` via JS function.
- **`getPerformanceMetrics.ts:49-51` and `performance/getPerformanceStats.ts:35-39` — `percentile_cont(p) within group (order by col)`.** No direct SQLite equivalent. **Approach:** compute in JS by pulling raw column values and computing percentile client-side.

## Phase 8 — Custom SQL functions registration
Register JS-side functions for `~*`, `regexp_replace`, `regexp` on the `better-sqlite3` `Database` handle. Either:
- (a) Expose the underlying handle via the adapter's API and call `db.function(...)`, OR
- (b) Instantiate `better-sqlite3` directly and pass to `PrismaBetterSqlite3` constructor.

Decide based on adapter's constructor signature.

## Phase 9 — Supporting scripts
### 9.1 `scripts/check-db.js`
- Swap adapter import & construction.
- Replace `select version()` + semver gate with `select sqlite_version()` and `>= 3.25` gate.
- Drop `?schema=` parsing.

### 9.2 `scripts/check-env.js`
- Drop `CLOUD_URL`/`CLICKHOUSE_URL`/`REDIS_URL` conditional block.

### 9.3 `scripts/seed/index.ts`
- Swap `PrismaPg` → `PrismaBetterSqlite3`.
- Update example error strings.
- Drop `?schema=` URL parsing.

### 9.4 `scripts/build-prisma-client.js` — no changes (engine-agnostic).

### 9.5 `package.json` scripts — no changes needed beyond dependency swap.

## Phase 10 — Docker & deployment
### 10.1 `Dockerfile`
- `ENV DATABASE_URL="file:/data/umami.db"`; add `VOLUME ["/data"]`.
- Bump `PRISMA_VERSION` to `7.6.0`.
- Swap `@prisma/adapter-pg` for `@prisma/adapter-better-sqlite3` + `better-sqlite3`.
- Ensure alpine image has build tools (`python3`, `make`, `g++`) for native module.

### 10.2 `docker-compose.yml`
- Remove the `db:` service.
- `umami:` service: `DATABASE_URL: file:/data/umami.db`, mount `/data` volume, drop `depends_on`.

### 10.3 `cypress/docker-compose.yml`
- Same treatment: drop postgres, switch DATABASE_URL.

## Phase 11 — Tests & validation
11.1. Update tests under `src/` that hardcode PG SQL expectations — grep for `ilike`, `date_trunc`, `::uuid`, `= ANY(`, `to_char` in `*.test.ts(x)`.
11.2. `pnpm lint` — must be clean.
11.3. `pnpm test` — fix breakages from helper rewrites.
11.4. `pnpm prisma migrate reset` + `pnpm seed-data -- --days 30 --clear`.
11.5. `pnpm dev` smoke test (manual).
11.6. `pnpm cypress-open` for E2E.

## Phase 12 — Documentation
12.1. `README.md` — update DB requirements (line 31), `DATABASE_URL` format (lines 46–53), Docker section (line 83).
12.2. Create `.env.example` with `DATABASE_URL=file:./prisma/umami.db` and `APP_SECRET=...`.
12.3. `AGENTS.md` — update Postgres references (architecture notes, build-db step, dual database layer).
12.4. `CONTRIBUTING.md` if it references DB setup.

---

## Risks & open questions
1. **Datetime wire format consistency** — verify Prisma 7 `PrismaBetterSqlite3` with `timestampFormat: 'iso-8601'` round-trips correctly through both client `.findMany()` and `$queryRawUnsafe`. Write a smoke test in Phase 11.
2. **`percentile_cont` replacement** — confirm callers tolerate JS-computed percentile.
3. **Regex functions** — confirm `PrismaBetterSqlite3` exposes the underlying `Database` for `db.function(...)`.
4. **`better-sqlite3` native build in Docker Alpine** — may need build tools or musl prebuilt.
5. **Performance** — SQLite single-writer; collect path may bottleneck under load. Out of scope but document.
6. **PR #1292 maintainer guidance** — moot since we're SQLite-only (rewriting in place, not branching).

## Recommended execution order
Phases 1 → 2 → 3 → 4 → 5 → 9 → 6 → 7 → 8 → 11 (lint+test gate) → 10 → 12.

Critical path: **Phases 4, 5, 7** (driver swap + helpers + relational-query rewrite).
